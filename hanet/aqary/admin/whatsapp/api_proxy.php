<?php
/**
 * WhatsApp API proxy for the browser.
 *
 * The service listens on 127.0.0.1:8010 only, so browsers reach it through here.
 * Only read-only status routes are forwarded; sending, login and logout go through
 * the WhatsApp pages (queue, account), which check permissions and log activity.
 *
 * Usage: api_proxy.php?endpoint=/app/info  (GET)
 * Allowed: /app/info, /devices, /device/status (this system's device)
 */

require_once __DIR__ . '/proxy_guard.hnt';
require_once __DIR__ . '/../include/whatsapp_init.hnt';

header('Content-Type: application/json; charset=utf-8');
header('Cache-Control: no-store');

if ($_SERVER['REQUEST_METHOD'] !== 'GET') {
    wa_proxy_deny(405, 'طلب غير مسموح');
}

$endpoint = isset($_GET['endpoint']) ? (string)$_GET['endpoint'] : '';

switch ($endpoint) {
    case '/app/info':
        $result = array('success' => true, 'data' => $whatsappAPI->getServiceInfo());
        break;

    case '/devices':
        try {
            $result = array('success' => true, 'data' => $whatsappAPI->listDevices());
        } catch (Exception $e) {
            http_response_code(502);
            $result = array('success' => false, 'error' => 'تعذر الوصول إلى خدمة واتساب');
        }
        break;

    case '/device/status':
        $result = $whatsappAPI->getDeviceStatus();
        if (!$result['success']) {
            http_response_code(502);
        }
        break;

    default:
        wa_proxy_deny(400, 'نقطة النهاية غير مسموحة');
}

echo json_encode($result, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES);
