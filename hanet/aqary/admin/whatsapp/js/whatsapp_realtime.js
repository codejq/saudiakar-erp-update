/**
 * WhatsApp Real-time Updates via Server-Sent Events (SSE)
 * Connects to ws_proxy.php for live device status
 */

class WhatsAppRealtime {
    constructor(options = {}) {
        this.proxyUrl = options.proxyUrl || 'ws_proxy.php';
        this.onDeviceUpdate = options.onDeviceUpdate || function() {};
        this.onConnectionChange = options.onConnectionChange || function() {};
        this.onError = options.onError || function() {};
        this.eventSource = null;
        this.reconnectTimeout = null;
        this.reconnectDelay = 3000;
        this.devices = [];
    }

    /**
     * Start listening for real-time updates
     */
    start() {
        this.connect();
    }

    /**
     * Connect to SSE stream
     */
    connect() {
        try {
            // Close existing connection
            if (this.eventSource) {
                this.eventSource.close();
            }

            // Connect to stream
            this.eventSource = new EventSource(this.proxyUrl + '?action=stream');

            this.eventSource.onopen = () => {
                console.log('✅ اتصال مباشر بخدمة الواتساب');
                this.onConnectionChange(true);

                // Clear reconnect timeout
                if (this.reconnectTimeout) {
                    clearTimeout(this.reconnectTimeout);
                    this.reconnectTimeout = null;
                }
            };

            this.eventSource.onmessage = (event) => {
                try {
                    const data = JSON.parse(event.data);
                    this.handleMessage(data);
                } catch (e) {
                    console.error('خطأ في معالجة البيانات:', e);
                }
            };

            this.eventSource.onerror = (error) => {
                console.error('❌ خطأ في الاتصال:', error);
                this.onConnectionChange(false);
                this.onError('فشل الاتصال بخدمة الواتساب');

                // Reconnect after delay
                this.scheduleReconnect();
            };

        } catch (e) {
            console.error('خطأ في بدء الاتصال:', e);
            this.onError(e.message);
            this.scheduleReconnect();
        }
    }

    /**
     * Handle incoming message
     */
    handleMessage(data) {
        switch (data.type) {
            case 'connected':
                console.log('🔌 تم الاتصال بالخادم');
                break;

            case 'devices':
                this.updateDevices(data.data);
                break;

            default:
                console.log('رسالة غير معروفة:', data);
        }
    }

    /**
     * Update devices list
     */
    updateDevices(wsData) {
        // Parse WebSocket response
        if (wsData && wsData.result) {
            const newDevices = wsData.result;

            // Check if devices changed
            const devicesChanged = JSON.stringify(this.devices) !== JSON.stringify(newDevices);

            if (devicesChanged) {
                this.devices = newDevices;
                this.onDeviceUpdate(this.devices);

                console.log('📱 الأجهزة المتصلة:', this.devices);
            }
        }
    }

    /**
     * Schedule reconnection
     */
    scheduleReconnect() {
        if (this.eventSource) {
            this.eventSource.close();
        }

        if (!this.reconnectTimeout) {
            console.log(`🔄 إعادة الاتصال بعد ${this.reconnectDelay / 1000} ثانية...`);
            this.reconnectTimeout = setTimeout(() => {
                this.reconnectTimeout = null;
                this.connect();
            }, this.reconnectDelay);
        }
    }

    /**
     * Stop listening
     */
    stop() {
        if (this.eventSource) {
            this.eventSource.close();
            this.eventSource = null;
        }

        if (this.reconnectTimeout) {
            clearTimeout(this.reconnectTimeout);
            this.reconnectTimeout = null;
        }

        this.onConnectionChange(false);
    }

    /**
     * Fetch devices once (without streaming)
     */
    fetchDevices(callback) {
        fetch(this.proxyUrl + '?action=fetch_devices')
            .then(response => response.json())
            .then(result => {
                if (result.success && result.data && result.data.result) {
                    const devices = result.data.result;
                    this.devices = devices;
                    if (callback) callback(devices);
                } else {
                    if (callback) callback([]);
                }
            })
            .catch(error => {
                console.error('خطأ في جلب الأجهزة:', error);
                if (callback) callback([]);
            });
    }

    /**
     * Check if specific device is connected
     */
    isDeviceConnected(deviceNumber) {
        return this.devices.some(device => {
            return device.device && device.device.startsWith(deviceNumber);
        });
    }

    /**
     * Get device info by number
     */
    getDeviceInfo(deviceNumber) {
        return this.devices.find(device => {
            return device.device && device.device.startsWith(deviceNumber);
        });
    }

    /**
     * Get all connected devices
     */
    getDevices() {
        return this.devices;
    }
}

/**
 * Helper function to display device status in UI
 */
function waEscapeHtml(value) {
    return String(value).replace(/[&<>"']/g, function (c) {
        return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
}

function updateDeviceStatusUI(devices) {
    const statusContainer = document.getElementById('device-status');
    if (!statusContainer) return;

    if (devices.length === 0) {
        statusContainer.innerHTML = `
            <div class="alert alert-warning">
                <i class="fa fa-exclamation-triangle"></i>
                لا توجد أجهزة متصلة حالياً
            </div>
        `;
        return;
    }

    let html = '<div class="connected-devices">';
    html += '<h4><i class="fa fa-mobile"></i> الأجهزة المتصلة</h4>';
    html += '<ul class="device-list">';

    devices.forEach(device => {
        const phone = device.device ? device.device.split('@')[0].split(':')[0] : 'غير معروف';
        const name = waEscapeHtml(device.name || 'بدون اسم');
        const phoneSafe = waEscapeHtml(phone);

        html += `
            <li class="device-item">
                <span class="device-status-indicator online"></span>
                <strong>${name}</strong>
                <span class="device-phone">${phoneSafe}</span>
            </li>
        `;
    });

    html += '</ul></div>';
    statusContainer.innerHTML = html;
}

/**
 * Helper function to show connection indicator
 */
function updateConnectionIndicator(isConnected) {
    const indicator = document.getElementById('connection-indicator');
    if (!indicator) return;

    if (isConnected) {
        indicator.className = 'connection-indicator connected';
        indicator.innerHTML = '<i class="fa fa-check-circle"></i> متصل';
    } else {
        indicator.className = 'connection-indicator disconnected';
        indicator.innerHTML = '<i class="fa fa-times-circle"></i> غير متصل';
    }
}

// Export for use in other scripts
if (typeof module !== 'undefined' && module.exports) {
    module.exports = WhatsAppRealtime;
}
