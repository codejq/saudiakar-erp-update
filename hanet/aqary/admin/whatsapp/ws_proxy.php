<?php
/**
 * WhatsApp status proxy for the browser (account page, js/whatsapp_realtime.js).
 *
 * The service listens on 127.0.0.1:8010 only. This file answers the page's status
 * requests from the service's REST API (GOWA v8 and v10) and keeps the response
 * format the page already reads: data.result = [{device: "<jid>", name: "..."}].
 *
 * Actions: fetch_devices, get_device_status, check_connection, logout (POST), stream (SSE).
 */

require_once __DIR__ . '/proxy_guard.hnt';
require_once __DIR__ . '/../include/whatsapp_init.hnt';

header('Cache-Control: no-store');

/**
 * Logged-in account in the format the page expects.
 */
function wa_proxy_devices(WhatsAppAPI $api)
{
    $status = $api->getDeviceStatus();
    $devices = array();

    if ($status['success'] && $status['is_logged_in']) {
        $jid = $status['jid'] !== '' ? $status['jid'] : $status['phone'] . '@s.whatsapp.net';
        $devices[] = array(
            'device' => $jid,
            'name' => $status['name'],
            'device_id' => $status['device_id']
        );
    }

    return array('status' => $status, 'devices' => $devices);
}

function wa_proxy_json($data)
{
    header('Content-Type: application/json; charset=utf-8');
    echo json_encode($data, JSON_UNESCAPED_UNICODE);
    exit;
}

$action = isset($_GET['action']) ? $_GET['action'] : (isset($_POST['action']) ? $_POST['action'] : '');

switch ($action) {
    case 'fetch_devices':
        $state = wa_proxy_devices($whatsappAPI);
        wa_proxy_json(array(
            'success' => $state['status']['success'],
            'data' => array('result' => $state['devices']),
            'error' => $state['status']['success'] ? null : $state['status']['error']
        ));
        break;

    case 'get_device_status':
        $status = $whatsappAPI->getDeviceStatus();
        wa_proxy_json(array(
            'success' => $status['success'],
            'data' => $status
        ));
        break;

    case 'check_connection':
        $status = $whatsappAPI->getDeviceStatus();
        wa_proxy_json(array(
            'success' => $status['success'] && $status['is_logged_in'],
            'data' => $status
        ));
        break;

    case 'logout':
        if ($_SERVER['REQUEST_METHOD'] !== 'POST') {
            wa_proxy_deny(405, 'طلب غير مسموح');
        }
        wa_proxy_json($whatsappAPI->logout());
        break;

    case 'stream':
        // Server-sent events: one device update every 3 seconds for up to 2 minutes.
        // The page reconnects by itself, so a PHP worker is never held forever.
        header('Content-Type: text/event-stream; charset=utf-8');
        header('X-Accel-Buffering: no');
        while (ob_get_level() > 0) {
            ob_end_flush();
        }
        @set_time_limit(150);

        echo "data: " . json_encode(array('type' => 'connected')) . "\n\n";
        flush();

        $until = time() + 120;
        while (time() < $until && !connection_aborted()) {
            $state = wa_proxy_devices($whatsappAPI);
            if ($state['status']['success']) {
                echo "data: " . json_encode(array(
                    'type' => 'devices',
                    'data' => array('result' => $state['devices'])
                ), JSON_UNESCAPED_UNICODE) . "\n\n";
            } else {
                echo ": service unavailable\n\n";
            }
            flush();
            sleep(3);
        }
        exit;

    default:
        wa_proxy_json(array(
            'success' => false,
            'error' => 'إجراء غير صحيح'
        ));
        break;
}
