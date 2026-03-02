const winston = require('winston');
const DailyRotateFile = require('winston-daily-rotate-file');
const path = require('path');
const fs = require('fs');

class Logger {
    constructor(config) {
        this.logDir = config.logging?.directory || './logs';
        this.maxResponseLength = Number(config.logging?.maxResponseLength || 2000);
        this.storePasswords = config.logging?.storePasswords !== false;

        if (!fs.existsSync(this.logDir)) {
            fs.mkdirSync(this.logDir, { recursive: true });
        }

        const eventFilter = (events) => winston.format((info) => {
            if (!info.event) {
                return false;
            }
            return events.includes(info.event) ? info : false;
        })();

        const jsonFormat = winston.format.combine(
            winston.format.timestamp(),
            winston.format.errors({ stack: true }),
            winston.format.json()
        );

        const consoleFormat = winston.format.combine(
            winston.format.colorize(),
            winston.format.timestamp({ format: 'YYYY-MM-DD HH:mm:ss' }),
            winston.format.printf(({ timestamp, level, message, event, sessionId, ...meta }) => {
                const labels = [event, sessionId ? `session=${sessionId}` : ''].filter(Boolean).join(' ');
                const detail = Object.keys(meta).length ? ` ${JSON.stringify(meta)}` : '';
                return `${timestamp} [${level}] ${message}${labels ? ` (${labels})` : ''}${detail}`;
            })
        );

        this.logger = winston.createLogger({
            level: config.logging?.level || 'info',
            transports: [
                new winston.transports.Console({ format: consoleFormat }),
                new DailyRotateFile({
                    filename: path.join(this.logDir, 'honeypot-%DATE%.log'),
                    datePattern: 'YYYY-MM-DD',
                    maxSize: config.logging?.maxSize || '20m',
                    maxFiles: config.logging?.maxFiles || '30d',
                    format: jsonFormat
                }),
                new DailyRotateFile({
                    filename: path.join(this.logDir, 'connections-%DATE%.log'),
                    datePattern: 'YYYY-MM-DD',
                    maxSize: config.logging?.maxSize || '20m',
                    maxFiles: config.logging?.maxFiles || '30d',
                    level: 'info',
                    format: winston.format.combine(
                        eventFilter(['connection', 'authentication', 'disconnection']),
                        jsonFormat
                    )
                }),
                new DailyRotateFile({
                    filename: path.join(this.logDir, 'commands-%DATE%.log'),
                    datePattern: 'YYYY-MM-DD',
                    maxSize: config.logging?.maxSize || '20m',
                    maxFiles: config.logging?.maxFiles || '30d',
                    level: 'info',
                    format: winston.format.combine(
                        eventFilter(['input', 'command', 'output', 'filesystem', 'ai']),
                        jsonFormat
                    )
                }),
                new DailyRotateFile({
                    filename: path.join(this.logDir, 'reports-%DATE%.log'),
                    datePattern: 'YYYY-MM-DD',
                    maxSize: config.logging?.maxSize || '20m',
                    maxFiles: config.logging?.maxFiles || '30d',
                    level: 'info',
                    format: winston.format.combine(
                        eventFilter(['honeypot_report']),
                        jsonFormat
                    )
                })
            ]
        });

        this.sessionLogs = new Map(); // sessionId -> timeline[]
    }

    truncate(text, max = this.maxResponseLength) {
        const value = String(text ?? '');
        if (value.length <= max) {
            return value;
        }
        return `${value.slice(0, max)}...(truncated ${value.length - max} chars)`;
    }

    appendSessionLog(sessionId, entry) {
        if (!sessionId) {
            return;
        }
        if (!this.sessionLogs.has(sessionId)) {
            this.sessionLogs.set(sessionId, []);
        }
        this.sessionLogs.get(sessionId).push({
            timestamp: new Date().toISOString(),
            ...entry
        });
    }

    logEvent(level, message, event, sessionId = null, meta = {}) {
        const payload = { event, sessionId, ...meta };
        this.logger.log({ level, message, event, sessionId, ...meta });
        this.appendSessionLog(sessionId, payload);
    }

    logConnection(sessionId, clientInfo) {
        this.logEvent('info', '新连接', 'connection', sessionId, {
            remoteAddress: clientInfo.remoteAddress,
            remotePort: clientInfo.remotePort
        });
    }

    logAuth(sessionId, username, password, remoteAddress, success = true, method = 'password') {
        const passwordValue = this.storePasswords ? password : '[masked]';
        this.logEvent('info', '认证尝试', 'authentication', sessionId, {
            username,
            password: this.truncate(passwordValue, 256),
            remoteAddress,
            success,
            method
        });
    }

    logInput(sessionId, input) {
        this.logEvent('info', '终端输入', 'input', sessionId, {
            input: this.truncate(input, 1000)
        });
    }

    logOutput(sessionId, output, source = 'unknown') {
        this.logEvent('info', '终端输出', 'output', sessionId, {
            source,
            output: this.truncate(output, this.maxResponseLength)
        });
    }

    logCommand(sessionId, command, response, aiGenerated = false, extra = {}) {
        this.logEvent('info', '命令执行', 'command', sessionId, {
            command: this.truncate(command, 1000),
            response: this.truncate(response, this.maxResponseLength),
            aiGenerated,
            ...extra
        });
    }

    logFilesystem(sessionId, operation, target, success, error = null) {
        this.logEvent('info', '文件系统操作', 'filesystem', sessionId, {
            operation,
            target,
            success,
            error
        });
    }

    logAI(sessionId, details = {}) {
        const level = details.status === 'failed' ? 'warn' : 'info';
        this.logEvent(level, 'AI 调用', 'ai', sessionId, details);
    }

    logHoneypotEvent(sessionId, payload = {}) {
        const report = {
            srcIP: payload.srcIP || '',
            srcPort: Number(payload.srcPort || 0),
            trapIP: payload.trapIP || '',
            trapPort: Number(payload.trapPort || 0),
            protocol: payload.protocol || '',
            event: payload.event || '',
            direction: payload.direction || '',
            filePath: payload.filePath || '',
            fileName: payload.fileName || '',
            fileSize: Number(payload.fileSize || 0),
            fileHash: payload.fileHash || '',
            status: payload.status || '',
            error: payload.error || '',
            message: payload.message || '',
            request: this.truncate(payload.request || '', 4000),
            response: this.truncate(payload.response || '', 4000)
        };
        this.logEvent('info', '蜜罐上报事件', 'honeypot_report', sessionId, report);
    }

    logDisconnection(sessionId, duration, reason = 'client_close') {
        this.logEvent('info', '会话结束', 'disconnection', sessionId, {
            duration,
            reason
        });
        this.saveSessionLog(sessionId);
    }

    saveSessionLog(sessionId) {
        const sessionData = this.sessionLogs.get(sessionId);
        if (!sessionData || sessionData.length === 0) {
            return;
        }

        const sessionDir = path.join(this.logDir, 'sessions');
        if (!fs.existsSync(sessionDir)) {
            fs.mkdirSync(sessionDir, { recursive: true });
        }

        const filename = path.join(sessionDir, `session-${sessionId}.json`);
        fs.writeFileSync(filename, JSON.stringify(sessionData, null, 2));
        this.sessionLogs.delete(sessionId);
    }

    cleanupSession(sessionId) {
        this.sessionLogs.delete(sessionId);
    }

    info(message, meta = {}) {
        this.logger.info(message, meta);
    }

    warn(message, meta = {}) {
        this.logger.warn(message, meta);
    }

    error(message, meta = {}) {
        this.logger.error(message, meta);
    }

    debug(message, meta = {}) {
        this.logger.debug(message, meta);
    }
}

module.exports = Logger;
