<?php
/**
 * WebSocket-Based Queue Processor
 * Processes pending WhatsApp messages via WebSocket with 5-second delays
 * All messages are sent through ws_proxy.php to avoid exposing port 8010
 */

// Set execution time
set_time_limit(300); // 5 minutes max
ini_set('memory_limit', '256M');

// Prevent multiple instances
$lockFile = __DIR__ . '/queue_processor_ws.lock';
$fp = fopen($lockFile, 'w');
if (!flock($fp, LOCK_EX | LOCK_NB)) {
    die(json_encode(array(
        'success' => false,
        'error' => 'معالج آخر يعمل حالياً'
    ), JSON_UNESCAPED_UNICODE));
}

require_once(__DIR__ . '/../../connectdb.hnt');

// Load dependencies
require_once(__DIR__ . '/../include/whatsapp_init.hnt');

// Configuration
define('BATCH_SIZE', 50); // Process 50 messages at a time
define('MAX_RETRIES', 3);
define('MESSAGE_DELAY', 5); // 5 seconds between messages to avoid WhatsApp blocking
define('RUN_BUDGET', 240); // Start no new message after 240 s (time limit is 300 s)
define('MAX_BULK_WAIT', 30); // Wait up to 30 s for a bulk gap; a longer wait is left to the next run

// whatsapp_init.hnt already created $whatsappAPI for the local service (direct connection).

/**
 * Process queue
 */
function processQueue() {
    global $db, $whatsappAPI;

    $processed = 0;
    $sent = 0;
    $failed = 0;
    $errors = array();

    // Get pending messages - ONLY messages where scheduled_time has passed or is NULL
    $now = date('Y-m-d H:i:s');
    $query = "SELECT * FROM whatsapp_queue
              WHERE (
                  -- Pending messages: immediate (NULL) or scheduled time has arrived
                  (status = 'pending' AND (scheduled_time IS NULL OR scheduled_time <= '$now'))
                  OR
                  -- Failed messages ready for retry
                  (status = 'failed' AND retry_count < " . MAX_RETRIES . " AND (scheduled_time IS NULL OR scheduled_time <= '$now'))
              )
              ORDER BY
                  -- Process immediate messages first, then scheduled
                  CASE WHEN scheduled_time IS NULL THEN 0 ELSE 1 END,
                  scheduled_time ASC,
                  priority DESC,
                  created_at ASC
              LIMIT " . BATCH_SIZE;

    $result = mysqli_query($db, $query);

    if (!$result) {
        return array(
            'success' => false,
            'error' => 'فشل استعلام قاعدة البيانات: ' . mysqli_error($db)
        );
    }

    $startedAt = time();
    $stoppedReason = '';

    // Bulk messages (bulk_send.hnt) carry send_gap in their metadata: keep at
    // least that many seconds between two bulk sends, across runs as well, so a
    // backlog is not sent in a burst that gets the number banned.
    $lastBulkSentAt = (int)wa_get_setting('bulk_last_sent_at', '0');
    $bulkPaused = false;

    while ($message = mysqli_fetch_assoc($result)) {
        // Leave the rest for the next run instead of being cut off mid-send.
        if (time() - $startedAt > RUN_BUDGET) {
            $stoppedReason = 'time_budget';
            break;
        }

        $messageMeta = wa_queue_metadata($message['metadata']);
        $bulkGap = (!empty($messageMeta['bulk_send']) && isset($messageMeta['send_gap']))
            ? max(0, (int)$messageMeta['send_gap'])
            : 0;
        if ($bulkGap > 0) {
            if ($bulkPaused) {
                continue;
            }
            $wait = $lastBulkSentAt + $bulkGap - time();
            if ($wait > 0) {
                if ($wait > MAX_BULK_WAIT || (time() - $startedAt + $wait) > RUN_BUDGET) {
                    // Leave the remaining bulk messages for a later run.
                    $bulkPaused = true;
                    continue;
                }
                sleep($wait);
            }
        }

        $processed++;

        // Update status to sending
        updateMessageStatus($message['id'], 'sending');

        // Get message text (users manually replace template variables before sending)
        $messageText = $message['message_text'];
        
        // Optional: If metadata contains variables, replace them automatically
        // This is for future bulk sending features where variables are passed programmatically
        if (!empty($message['metadata'])) {
            $metadata = json_decode($message['metadata'], true);
            if (is_array($metadata) && isset($metadata['variables']) && is_array($metadata['variables'])) {
                $messageText = wa_replace_template_vars($messageText, $metadata['variables']);
            }
        }

        // Determine message type and send DIRECTLY using WhatsAppAPI class
        // IMPORTANT: Use *Direct() methods to bypass queue and actually send via HTTP
        $sendResult = null;

        if ($bulkGap > 0) {
            $lastBulkSentAt = time();
            wa_set_setting('bulk_last_sent_at', (string)$lastBulkSentAt);
        }

        if ($message['attachment_path'] && file_exists($message['attachment_path'])) {
            // Send file using API class (direct method - bypasses queue)
            $sendResult = $whatsappAPI->sendFileDirect(
                $message['recipient'],
                $message['attachment_path'],
                $messageText
            );
        } else {
            // Send text message using API class (direct method - bypasses queue)
            $sendResult = $whatsappAPI->sendMessageDirect(
                $message['recipient'],
                $messageText
            );
        }

        if ($sendResult && $sendResult['success']) {
            $sent++;

            // Update status to sent (whatsapp_queue has no message_id column)
            updateMessageStatus($message['id'], 'sent', array(
                'sent_at' => date('Y-m-d H:i:s'),
                'error_message' => null
            ));

            // Log activity
            wa_log_activity('message_sent', sprintf(
                'تم إرسال رسالة إلى %s',
                wa_format_phone_display($message['recipient'])
            ));

        } elseif (!empty($sendResult['not_ready'])) {
            // Account disconnected or still connecting (HTTP 409): keep the message
            // pending without using a retry, and stop until the next run.
            $processed--;
            updateMessageStatus($message['id'], 'pending', array(
                'error_message' => $sendResult['error']
            ));
            $stoppedReason = 'device_not_ready';
            break;

        } else {
            $failed++;
            $retryCount = $message['retry_count'] + 1;
            $errorMsg = isset($sendResult['error']) ? $sendResult['error'] : 'خطأ غير معروف';

            if ($retryCount >= MAX_RETRIES) {
                // Max retries reached
                updateMessageStatus($message['id'], 'failed', array(
                    'error_message' => $errorMsg,
                    'retry_count' => $retryCount
                ));

                $errors[] = sprintf(
                    'فشل إرسال الرسالة #%d بعد %d محاولات: %s',
                    $message['id'],
                    $retryCount,
                    $errorMsg
                );
            } else {
                // Schedule retry with exponential backoff
                $retryDelay = pow(2, $retryCount) * 60; // 2min, 4min, 8min
                $nextRetry = date('Y-m-d H:i:s', time() + $retryDelay);

                updateMessageStatus($message['id'], 'pending', array(
                    'error_message' => $errorMsg,
                    'retry_count' => $retryCount,
                    'scheduled_time' => $nextRetry
                ));
            }
        }

        // IMPORTANT: 5-second delay between messages to avoid WhatsApp blocking
        if ($processed < mysqli_num_rows($result)) {
            sleep(MESSAGE_DELAY);
        }
    }

    return array(
        'success' => true,
        'processed' => $processed,
        'sent' => $sent,
        'failed' => $failed,
        'stopped' => $stoppedReason,
        'errors' => $errors
    );
}

/**
 * Update message status
 */
function updateMessageStatus($messageId, $status, $extraData = array()) {
    global $db;

    $updates = array("status = '" . mysqli_real_escape_string($db, $status) . "'");

    foreach ($extraData as $key => $value) {
        if ($value === null) {
            $updates[] = "$key = NULL";
        } else {
            $updates[] = "$key = '" . mysqli_real_escape_string($db, $value) . "'";
        }
    }

    $query = "UPDATE whatsapp_queue SET " . implode(', ', $updates) . "
              WHERE id = " . (int)$messageId;

    mysqli_query($db, $query);
}

// Run processor
$result = processQueue();

// Release lock
flock($fp, LOCK_UN);
fclose($fp);
@unlink($lockFile);

// Output result
header('Content-Type: application/json; charset=utf-8');
echo json_encode($result, JSON_UNESCAPED_UNICODE);

// If run via command line, also output to console
if (php_sapi_name() === 'cli') {
    echo "\n";
    echo "معالجة: {$result['processed']}\n";
    echo "تم الإرسال: {$result['sent']}\n";
    echo "فشل: {$result['failed']}\n";

    if (!empty($result['errors'])) {
        echo "\nالأخطاء:\n";
        foreach ($result['errors'] as $error) {
            echo "- $error\n";
        }
    }
}
