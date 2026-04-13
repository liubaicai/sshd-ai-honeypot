const { Server } = require('ssh2');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const Logger = require('./logger');
const AIService = require('./ai-service');
const VirtualFileSystem = require('./filesystem');
const CommandHandler = require('./command-handler');
const { WINDOWS_PROFILE, resolveWindowsAccountName } = require('./windows-profile');

const DEFAULT_CONFIG = require('../config.example.json');

function loadConfig() {
    const configPath = path.join(__dirname, '..', 'config.json');
    let loadedConfig;

    try {
        loadedConfig = JSON.parse(fs.readFileSync(configPath, 'utf8'));
    } catch (error) {
        console.warn('未找到 config.json，使用内置默认配置');
        loadedConfig = JSON.parse(JSON.stringify(DEFAULT_CONFIG));
        try {
            fs.writeFileSync(configPath, JSON.stringify(DEFAULT_CONFIG, null, 2), 'utf8');
            console.warn('已将默认配置写入 config.json，请根据需要修改后重启服务');
        } catch (writeError) {
            console.warn('内置默认配置写入失败（只读环境？）', writeError.message);
        }
    }

    const parseBooleanEnv = (value) => {
        if (typeof value !== 'string') {
            return null;
        }
        const normalized = value.trim().toLowerCase();
        if (['1', 'true', 'yes', 'on'].includes(normalized)) {
            return true;
        }
        if (['0', 'false', 'no', 'off'].includes(normalized)) {
            return false;
        }
        return null;
    };

    const readEnv = (keys) => {
        for (const key of keys) {
            const value = process.env[key];
            if (typeof value === 'string' && value.trim() !== '') {
                return value;
            }
        }
        return null;
    };

    loadedConfig.ai = loadedConfig.ai || {};

    const enabledEnv = readEnv(['HONEYPOT_AI_ENABLED', 'AI_ENABLED']);
    const pureModeEnv = readEnv(['HONEYPOT_AI_PURE_MODE', 'AI_PURE_MODE']);
    const hostEnv = readEnv(['HONEYPOT_AI_HOST', 'AI_HOST']);
    const apiKeyEnv = readEnv(['HONEYPOT_AI_API_KEY', 'AI_API_KEY']);
    const modelEnv = readEnv(['HONEYPOT_AI_MODEL', 'AI_MODEL']);

    const parsedEnabled = parseBooleanEnv(enabledEnv);
    const parsedPureMode = parseBooleanEnv(pureModeEnv);

    if (parsedEnabled !== null) {
        loadedConfig.ai.enabled = parsedEnabled;
    }
    if (parsedPureMode !== null) {
        loadedConfig.ai.pureMode = parsedPureMode;
    }
    if (hostEnv !== null) {
        loadedConfig.ai.host = hostEnv;
    }
    if (apiKeyEnv !== null) {
        loadedConfig.ai.apiKey = apiKeyEnv;
    }
    if (modelEnv !== null) {
        loadedConfig.ai.model = modelEnv;
    }

    return loadedConfig;
}

function createSessionId() {
    if (typeof crypto.randomUUID === 'function') {
        return crypto.randomUUID();
    }
    return crypto.randomBytes(16).toString('hex');
}

function getHostKey(logger) {
    const keyPath = path.join(__dirname, '..', 'host.key');
    if (fs.existsSync(keyPath)) {
        return fs.readFileSync(keyPath, 'utf8');
    }

    logger.info('未检测到 host.key，正在生成新的 SSH 主机密钥');
    const { privateKey } = crypto.generateKeyPairSync('rsa', {
        modulusLength: 2048,
        privateKeyEncoding: { type: 'pkcs1', format: 'pem' },
        publicKeyEncoding: { type: 'spki', format: 'pem' }
    });
    fs.writeFileSync(keyPath, privateKey, { mode: 0o600 });
    logger.info('SSH 主机密钥已保存', { keyPath });
    return privateKey;
}

const config = loadConfig();
const logger = new Logger(config);
const aiService = new AIService(config, logger);
const virtualFS = new VirtualFileSystem(config, logger);
const commandHandler = new CommandHandler(virtualFS, aiService, logger, config);
const HOST = config.ssh?.host || '0.0.0.0';
const PORT = config.ssh?.port || 22;
const activeSessions = new Map();
const connectionsByIP = new Map();
const SFTP_STATUS = {
    OK: 0,
    EOF: 1,
    NO_SUCH_FILE: 2,
    PERMISSION_DENIED: 3,
    FAILURE: 4,
    OP_UNSUPPORTED: 8
};
const SFTP_OPEN_MODE = {
    READ: 0x00000001,
    WRITE: 0x00000002,
    APPEND: 0x00000004,
    CREAT: 0x00000008,
    TRUNC: 0x00000010,
    EXCL: 0x00000020
};

function getSessionState(sessionId) {
    return activeSessions.get(sessionId);
}

function ensureRuntimeSession(sessionId) {
    const state = getSessionState(sessionId);
    if (!state || state.runtimeReady) {
        return state;
    }

    const username = state.username || WINDOWS_PROFILE.defaultUser;
    virtualFS.initSession(sessionId, username);
    aiService.initSession(sessionId, {
        username,
        remoteAddress: state.remoteAddress,
        hostname: WINDOWS_PROFILE.computerName,
        sessionId
    });
    state.runtimeReady = true;
    return state;
}

function finalizeSession(sessionId, reason = 'client_close') {
    const state = getSessionState(sessionId);
    if (!state || state.finalized) {
        return;
    }

    state.finalized = true;
    const duration = Date.now() - state.startTime;
    logger.logDisconnection(sessionId, duration, reason);

    commandHandler.cleanupSession(sessionId);
    virtualFS.cleanupSession(sessionId);
    aiService.cleanupSession(sessionId);
    activeSessions.delete(sessionId);
    const ipCount = connectionsByIP.get(state.remoteAddress) || 0;
    if (ipCount <= 1) {
        connectionsByIP.delete(state.remoteAddress);
    } else {
        connectionsByIP.set(state.remoteAddress, ipCount - 1);
    }
}

function registerChannel(sessionId) {
    const state = getSessionState(sessionId);
    if (!state) {
        return;
    }
    state.channelCount += 1;
}

function unregisterChannel(sessionId, reason = 'channel_close') {
    const state = getSessionState(sessionId);
    if (!state) {
        return;
    }
    state.channelCount = Math.max(0, state.channelCount - 1);
    if (state.closed && state.channelCount === 0) {
        finalizeSession(sessionId, reason);
    }
}

function getPrompt(sessionId) {
    const promptPath = virtualFS.getPromptPath(sessionId);
    return `${promptPath}>`;
}

function normalizeForTerminal(text) {
    return String(text || '').replace(/\r?\n/g, '\r\n');
}

function logReportEvent(sessionId, message, request = '', response = '', extra = {}) {
    const state = getSessionState(sessionId);
    if (!state) {
        return;
    }

    logger.logHoneypotEvent(sessionId, {
        srcIP: state.remoteAddress || '',
        srcPort: state.remotePort || 0,
        trapIP: state.localAddress || HOST,
        trapPort: state.localPort || PORT,
        message,
        request,
        response,
        ...extra
    });
}

function toSftpAttrs(statInfo) {
    return {
        mode: statInfo.mode,
        uid: statInfo.uid,
        gid: statInfo.gid,
        size: statInfo.size,
        atime: statInfo.atime,
        mtime: statInfo.mtime
    };
}

function parseScpCommand(command) {
    const cmd = String(command || '').trim();
    const parts = cmd.split(/\s+/);
    const args = parts.slice(1);
    const target = args.filter((x) => !x.startsWith('-')).pop() || '.';
    return {
        isScp: parts[0] === 'scp',
        isUpload: args.includes('-t'),
        isDownload: args.includes('-f'),
        target
    };
}

function sendScpError(channel, message) {
    const text = `${String(message || 'SCP protocol error')}\n`;
    channel.write(Buffer.concat([Buffer.from([1]), Buffer.from(text, 'utf8')]));
}

function finalizeExecChannel(channel, exitCode = 0) {
    if (typeof channel.exit === 'function') {
        channel.exit(exitCode);
    }
    if (!channel.destroyed && typeof channel.end === 'function') {
        channel.end();
    }
}

async function executeCommand(sessionId, channel, command) {
    logger.logInput(sessionId, command);
    const result = await commandHandler.handleCommand(sessionId, command);
    logger.logCommand(sessionId, command, result.output, result.aiGenerated, {
        source: result.source,
        exitCode: result.exitCode
    });
    logReportEvent(sessionId, 'command_io', command, result.output || '');

    if (result.output) {
        logger.logOutput(sessionId, result.output, result.source);
        channel.write(`${normalizeForTerminal(result.output)}\r\n`);
    }
    return result;
}

function handleShellChannel(channel, sessionId) {
    ensureRuntimeSession(sessionId);
    const state = getSessionState(sessionId);
    if (!Array.isArray(state.inputHistory)) {
        state.inputHistory = [];
    }
    state.historyCursor = null;

    channel.write(`${WINDOWS_PROFILE.banner}\r\n`);
    channel.write('(c) Microsoft Corporation. All rights reserved.\r\n\r\n');
    channel.write(getPrompt(sessionId));

    let commandBuffer = '';
    let queue = Promise.resolve();

    const redrawInputLine = () => {
        channel.write(`\r\x1b[2K${getPrompt(sessionId)}${commandBuffer}`);
    };

    const navigateHistory = (direction) => {
        const history = state.inputHistory || [];
        if (history.length === 0) {
            return;
        }

        if (direction < 0) {
            if (state.historyCursor === null) {
                state.historyCursor = history.length - 1;
            } else {
                state.historyCursor = Math.max(0, state.historyCursor - 1);
            }
        } else {
            if (state.historyCursor === null) {
                return;
            }
            if (state.historyCursor >= history.length - 1) {
                state.historyCursor = null;
                commandBuffer = '';
                redrawInputLine();
                return;
            }
            state.historyCursor += 1;
        }

        commandBuffer = state.historyCursor === null ? '' : history[state.historyCursor] || '';
        redrawInputLine();
    };

    const pushInputHistory = (command) => {
        if (!command) {
            return;
        }
        const history = state.inputHistory;
        const last = history[history.length - 1];
        if (last !== command) {
            history.push(command);
        }
        if (history.length > 200) {
            history.shift();
        }
        state.historyCursor = null;
    };

    const IDLE_TIMEOUT_MS = config.ssh?.idleTimeoutMs || 300000;
    let escapeBuffer = '';
    let idleTimer = null;

    const resetIdleTimer = () => {
        if (idleTimer) clearTimeout(idleTimer);
        idleTimer = setTimeout(() => {
            logger.info('会话空闲超时，自动断开', { sessionId });
            channel.write('\r\nConnection closed due to inactivity.\r\n');
            channel.close();
        }, IDLE_TIMEOUT_MS);
    };
    resetIdleTimer();

    const processInput = async (chunk) => {
        resetIdleTimer();
        const rawInput = chunk.toString('utf8');
        const input = escapeBuffer + rawInput;
        escapeBuffer = '';
        for (let i = 0; i < input.length; i += 1) {
            const char = input[i];
            if (char === '\x1b') {
                if (i + 1 >= input.length) {
                    escapeBuffer = '\x1b';
                    break;
                }
                if (input[i + 1] === '[') {
                    if (i + 2 >= input.length) {
                        escapeBuffer = '\x1b[';
                        break;
                    }
                    const code = input[i + 2];
                    if (code === 'A') {
                        navigateHistory(-1);
                        i += 2;
                        continue;
                    }
                    if (code === 'B') {
                        navigateHistory(1);
                        i += 2;
                        continue;
                    }
                    if (code === 'C' || code === 'D') {
                        i += 2;
                        continue;
                    }
                    i += 2;
                    continue;
                }
                i += 1;
                continue;
            }

            if (char === '\u0003') {
                commandBuffer = '';
                state.historyCursor = null;
                logger.logInput(sessionId, '^C');
                channel.write('^C\r\n');
                channel.write(getPrompt(sessionId));
                continue;
            }

            if (char === '\u0004') {
                logger.logInput(sessionId, '^D');
                channel.write('\r\n');
                channel.close();
                return;
            }

            if (char === '\u007f' || char === '\b') {
                if (commandBuffer.length > 0) {
                    commandBuffer = commandBuffer.slice(0, -1);
                    channel.write('\b \b');
                }
                continue;
            }

            if (char === '\r' || char === '\n') {
                const command = commandBuffer.trim();
                commandBuffer = '';
                state.historyCursor = null;
                channel.write('\r\n');

                if (!command) {
                    channel.write(getPrompt(sessionId));
                    continue;
                }
                pushInputHistory(command);

                if (command.toLowerCase() === 'exit') {
                    logger.logInput(sessionId, command);
                    logger.logCommand(sessionId, command, 'exit', false, { source: 'builtin', exitCode: 0 });
                    channel.close();
                    return;
                }

                try {
                    await executeCommand(sessionId, channel, command);
                } catch (error) {
                    logger.error('命令执行失败', { sessionId, error: error.message, stack: error.stack });
                    channel.write('Internal error\r\n');
                }

                channel.write(getPrompt(sessionId));
                continue;
            }

            if (char === '\t') {
                continue;
            }

            commandBuffer += char;
            state.historyCursor = null;
            channel.write(char);
        }
    };

    channel.on('data', (chunk) => {
        queue = queue.then(() => processInput(chunk)).catch((error) => {
            logger.error('输入处理失败', { sessionId, error: error.message, stack: error.stack });
            channel.write('\r\nInternal error\r\n');
            channel.write(getPrompt(sessionId));
        });
    });

    channel.on('error', (error) => {
        logger.error('Shell 通道错误', { sessionId, error: error.message });
    });

    channel.on('close', () => {
        if (idleTimer) clearTimeout(idleTimer);
        unregisterChannel(sessionId, 'shell_close');
    });
}

function handleSftpChannel(sftp, sessionId) {
    ensureRuntimeSession(sessionId);
    const handles = new Map();
    let closeTimer = null;

    const makeHandle = (data) => {
        const id = crypto.randomBytes(8).toString('hex');
        handles.set(id, data);
        return Buffer.from(id, 'utf8');
    };

    const getHandle = (handle) => handles.get(Buffer.from(handle).toString('utf8'));
    const dropHandle = (handle) => handles.delete(Buffer.from(handle).toString('utf8'));
    const clearCloseTimer = () => {
        if (closeTimer) {
            clearTimeout(closeTimer);
            closeTimer = null;
        }
    };
    const scheduleSoftClose = () => {
        clearCloseTimer();
        closeTimer = setTimeout(() => {
            if (handles.size === 0 && !sftp.destroyed && !sftp.writableEnded) {
                sftp.end();
            }
        }, 250);
    };

    logReportEvent(sessionId, 'sftp_connected', '', '', {
        protocol: 'sftp',
        event: 'connection',
        status: 'success'
    });

    sftp.on('REALPATH', (reqid, givenPath) => {
        const session = virtualFS.getSession(sessionId);
        const fullPath = virtualFS.resolvePath(session, givenPath || '.');
        const displayPath = virtualFS.toDisplayPath(fullPath);
        sftp.name(reqid, [{ filename: displayPath, longname: displayPath, attrs: {} }]);
    });

    sftp.on('STAT', (reqid, givenPath) => {
        const stat = virtualFS.statPath(sessionId, givenPath || '.');
        if (!stat.success) {
            sftp.status(reqid, SFTP_STATUS.NO_SUCH_FILE);
            return;
        }
        sftp.attrs(reqid, toSftpAttrs(stat.stats));
    });

    sftp.on('LSTAT', (reqid, givenPath) => {
        const stat = virtualFS.statPath(sessionId, givenPath || '.');
        if (!stat.success) {
            sftp.status(reqid, SFTP_STATUS.NO_SUCH_FILE);
            return;
        }
        sftp.attrs(reqid, toSftpAttrs(stat.stats));
    });

    sftp.on('OPENDIR', (reqid, givenPath) => {
        clearCloseTimer();
        const stat = virtualFS.statPath(sessionId, givenPath || '.');
        if (!stat.success || stat.node.type !== 'directory') {
            sftp.status(reqid, SFTP_STATUS.NO_SUCH_FILE);
            return;
        }

        const names = Object.keys(stat.node.children || {}).sort((a, b) => a.localeCompare(b));
        sftp.handle(reqid, makeHandle({
            type: 'dir',
            basePath: stat.fullPath,
            names,
            cursor: 0
        }));
    });

    sftp.on('READDIR', (reqid, handle) => {
        const entry = getHandle(handle);
        if (!entry || entry.type !== 'dir') {
            sftp.status(reqid, SFTP_STATUS.FAILURE);
            return;
        }

        if (entry.cursor >= entry.names.length) {
            sftp.status(reqid, SFTP_STATUS.EOF);
            return;
        }

        const chunk = entry.names.slice(entry.cursor, entry.cursor + 50);
        entry.cursor += chunk.length;

        const response = [];
        for (const name of chunk) {
            const filePath = path.posix.join(entry.basePath, name);
            const stat = virtualFS.statPath(sessionId, filePath);
            if (!stat.success) {
                continue;
            }
            response.push({
                filename: name,
                longname: name,
                attrs: toSftpAttrs(stat.stats)
            });
        }

        sftp.name(reqid, response);
    });

    sftp.on('OPEN', (reqid, filename, flags) => {
        clearCloseTimer();
        const filePath = String(filename || '.');
        const stat = virtualFS.statPath(sessionId, filePath);
        const canRead = (flags & SFTP_OPEN_MODE.READ) !== 0;
        const canWrite = (flags & SFTP_OPEN_MODE.WRITE) !== 0 ||
            (flags & SFTP_OPEN_MODE.TRUNC) !== 0 ||
            (flags & SFTP_OPEN_MODE.APPEND) !== 0;
        const wantsCreate = (flags & SFTP_OPEN_MODE.CREAT) !== 0;
        const wantsTrunc = (flags & SFTP_OPEN_MODE.TRUNC) !== 0;
        const wantsAppend = (flags & SFTP_OPEN_MODE.APPEND) !== 0;

        if (!stat.success && !canWrite && !wantsCreate) {
            sftp.status(reqid, SFTP_STATUS.NO_SUCH_FILE);
            return;
        }

        if (canWrite && !stat.success) {
            const initResult = virtualFS.writeFile(sessionId, filePath, '');
            if (!initResult.success) {
                sftp.status(reqid, SFTP_STATUS.FAILURE);
                return;
            }
        }

        if (canWrite && wantsTrunc) {
            const truncResult = virtualFS.writeFile(sessionId, filePath, '');
            if (!truncResult.success) {
                sftp.status(reqid, SFTP_STATUS.FAILURE);
                return;
            }
        }

        const currentStat = virtualFS.statPath(sessionId, filePath);
        if (!currentStat.success || currentStat.node.type !== 'file') {
            sftp.status(reqid, SFTP_STATUS.FAILURE);
            return;
        }

        const fileHandle = {
            type: 'file',
            filePath: currentStat.fullPath,
            canRead,
            canWrite,
            append: wantsAppend,
            bytesRead: 0,
            bytesWritten: 0,
            writeHash: crypto.createHash('sha256')
        };

        sftp.handle(reqid, makeHandle(fileHandle));
    });

    sftp.on('FSTAT', (reqid, handle) => {
        const entry = getHandle(handle);
        if (!entry || entry.type !== 'file') {
            sftp.status(reqid, SFTP_STATUS.FAILURE);
            return;
        }
        const stat = virtualFS.statPath(sessionId, entry.filePath);
        if (!stat.success) {
            sftp.status(reqid, SFTP_STATUS.NO_SUCH_FILE);
            return;
        }
        sftp.attrs(reqid, toSftpAttrs(stat.stats));
    });

    sftp.on('READ', (reqid, handle, offset, length) => {
        const entry = getHandle(handle);
        if (!entry || entry.type !== 'file' || !entry.canRead) {
            sftp.status(reqid, SFTP_STATUS.FAILURE);
            return;
        }

        const result = virtualFS.readFile(sessionId, entry.filePath);
        if (!result.success) {
            sftp.status(reqid, SFTP_STATUS.NO_SUCH_FILE);
            return;
        }

        const raw = Buffer.from(result.content || '', 'latin1');
        const chunk = raw.slice(Number(offset), Number(offset) + Number(length));
        if (chunk.length === 0) {
            sftp.status(reqid, SFTP_STATUS.EOF);
            return;
        }
        entry.bytesRead += chunk.length;
        sftp.data(reqid, chunk);
    });

    sftp.on('WRITE', (reqid, handle, offset, data) => {
        const entry = getHandle(handle);
        if (!entry || entry.type !== 'file' || !entry.canWrite) {
            sftp.status(reqid, SFTP_STATUS.FAILURE);
            return;
        }

        const current = virtualFS.readFile(sessionId, entry.filePath);
        if (!current.success) {
            sftp.status(reqid, SFTP_STATUS.NO_SUCH_FILE);
            return;
        }

        const currentBuffer = Buffer.from(current.content || '', 'latin1');
        const writeOffset = entry.append ? currentBuffer.length : Number(offset);
        const requiredLength = Math.max(currentBuffer.length, writeOffset + data.length);
        const nextBuffer = Buffer.alloc(requiredLength);
        currentBuffer.copy(nextBuffer, 0, 0, currentBuffer.length);
        Buffer.from(data).copy(nextBuffer, writeOffset, 0, data.length);

        const saveResult = virtualFS.writeFile(sessionId, entry.filePath, nextBuffer.toString('latin1'));
        if (!saveResult.success) {
            sftp.status(reqid, SFTP_STATUS.FAILURE);
            return;
        }

        entry.bytesWritten += data.length;
        entry.writeHash.update(data);
        sftp.status(reqid, SFTP_STATUS.OK);
    });

    sftp.on('REMOVE', (reqid, targetPath) => {
        const result = virtualFS.remove(sessionId, String(targetPath || ''), { force: false });
        sftp.status(reqid, result.success ? SFTP_STATUS.OK : SFTP_STATUS.FAILURE);
    });

    sftp.on('RMDIR', (reqid, targetPath) => {
        const result = virtualFS.remove(sessionId, String(targetPath || ''), { recursive: true, force: false });
        sftp.status(reqid, result.success ? SFTP_STATUS.OK : SFTP_STATUS.FAILURE);
    });

    sftp.on('MKDIR', (reqid, targetPath) => {
        const result = virtualFS.createDirectory(sessionId, String(targetPath || ''), { parents: false });
        sftp.status(reqid, result.success ? SFTP_STATUS.OK : SFTP_STATUS.FAILURE);
    });

    sftp.on('RENAME', (reqid, oldPath, newPath) => {
        const result = virtualFS.move(sessionId, String(oldPath || ''), String(newPath || ''));
        sftp.status(reqid, result.success ? SFTP_STATUS.OK : SFTP_STATUS.FAILURE);
    });

    sftp.on('CLOSE', (reqid, handle) => {
        const entry = getHandle(handle);
        if (entry && entry.type === 'file') {
            if (entry.bytesWritten > 0) {
                logReportEvent(sessionId, 'sftp_file_transfer', entry.filePath, '', {
                    protocol: 'sftp',
                    event: 'file_transfer',
                    direction: 'upload',
                    filePath: entry.filePath,
                    fileName: path.posix.basename(entry.filePath),
                    fileSize: entry.bytesWritten,
                    fileHash: entry.writeHash.digest('hex'),
                    status: 'success'
                });
            } else if (entry.bytesRead > 0) {
                logReportEvent(sessionId, 'sftp_file_transfer', entry.filePath, '', {
                    protocol: 'sftp',
                    event: 'file_transfer',
                    direction: 'download',
                    filePath: entry.filePath,
                    fileName: path.posix.basename(entry.filePath),
                    fileSize: entry.bytesRead,
                    status: 'success'
                });
            }
        }

        dropHandle(handle);
        sftp.status(reqid, SFTP_STATUS.OK);
        scheduleSoftClose();
    });

    sftp.on('SETSTAT', (reqid) => {
        sftp.status(reqid, SFTP_STATUS.OK);
    });

    sftp.on('FSETSTAT', (reqid) => {
        sftp.status(reqid, SFTP_STATUS.OK);
    });

    sftp.on('READLINK', (reqid) => {
        sftp.status(reqid, SFTP_STATUS.OP_UNSUPPORTED);
    });

    sftp.on('SYMLINK', (reqid) => {
        sftp.status(reqid, SFTP_STATUS.OP_UNSUPPORTED);
    });

    sftp.on('EXTENDED', (reqid, extName) => {
        clearCloseTimer();
        const name = String(extName || '');
        if (name === 'fsync@openssh.com') {
            sftp.status(reqid, SFTP_STATUS.OK);
            return;
        }
        sftp.status(reqid, SFTP_STATUS.OP_UNSUPPORTED);
    });

    sftp.on('error', (error) => {
        clearCloseTimer();
        logger.error('SFTP 通道错误', { sessionId, error: error.message });
        logReportEvent(sessionId, 'sftp_error', '', '', {
            protocol: 'sftp',
            event: 'error',
            status: 'failed',
            error: error.message
        });
    });

    sftp.on('close', () => {
        clearCloseTimer();
    });
}

function handleScpChannel(channel, sessionId, command) {
    ensureRuntimeSession(sessionId);
    const parsed = parseScpCommand(command);

    logReportEvent(sessionId, 'scp_connected', command, '', {
        protocol: 'scp',
        event: 'connection',
        status: 'success'
    });

    if (!parsed.isUpload && !parsed.isDownload) {
        sendScpError(channel, 'Unsupported SCP mode');
        channel.close();
        return Promise.resolve();
    }

    if (parsed.isUpload) {
        return new Promise((resolve) => {
            let pendingMeta = null;
            let incoming = Buffer.alloc(0);
            let settled = false;

            channel.write(Buffer.from([0]));

            const finish = (exitCode = 0) => {
                if (settled) {
                    return;
                }
                settled = true;
                finalizeExecChannel(channel, exitCode);
                resolve();
            };

            channel.on('data', (chunk) => {
                incoming = Buffer.concat([incoming, Buffer.from(chunk)]);

                while (incoming.length > 0) {
                    if (!pendingMeta) {
                        if (incoming[0] === 0) {
                            incoming = incoming.slice(1);
                            continue;
                        }

                        const lineEnd = incoming.indexOf(0x0a);
                        if (lineEnd < 0) {
                            break;
                        }

                        const line = incoming.slice(0, lineEnd).toString('utf8').trim();
                        incoming = incoming.slice(lineEnd + 1);

                        const fileMatch = /^C(\d{4})\s+(\d+)\s+(.+)$/.exec(line);
                        if (!fileMatch) {
                            if (line.startsWith('E')) {
                                channel.write(Buffer.from([0]));
                                finish(0);
                                return;
                            }
                            sendScpError(channel, `Unsupported SCP command: ${line}`);
                            finish(1);
                            return;
                        }

                        pendingMeta = {
                            mode: fileMatch[1],
                            size: Number(fileMatch[2]),
                            name: fileMatch[3]
                        };
                        channel.write(Buffer.from([0]));
                        continue;
                    }

                    const expected = pendingMeta.size + 1;
                    if (incoming.length < expected) {
                        break;
                    }

                    const fileBuffer = incoming.slice(0, pendingMeta.size);
                    const marker = incoming[pendingMeta.size];
                    incoming = incoming.slice(expected);

                    if (marker !== 0) {
                        sendScpError(channel, 'Invalid SCP file terminator');
                        finish(1);
                        return;
                    }

                    const targetStat = virtualFS.statPath(sessionId, parsed.target);
                    let targetPath = parsed.target;
                    if (targetStat.success && targetStat.node.type === 'directory') {
                        targetPath = path.posix.join(parsed.target, pendingMeta.name);
                    }

                    const writeResult = virtualFS.writeFile(sessionId, targetPath, fileBuffer.toString('latin1'));
                    const hash = crypto.createHash('sha256').update(fileBuffer).digest('hex');

                    logReportEvent(sessionId, 'scp_file_transfer', command, writeResult.success ? 'ok' : 'error', {
                        protocol: 'scp',
                        event: 'file_transfer',
                        direction: 'upload',
                        filePath: targetPath,
                        fileName: pendingMeta.name,
                        fileSize: pendingMeta.size,
                        fileHash: hash,
                        status: writeResult.success ? 'success' : 'failed',
                        error: writeResult.error || ''
                    });

                    if (!writeResult.success) {
                        sendScpError(channel, writeResult.error || 'write failed');
                        finish(1);
                        return;
                    }

                    pendingMeta = null;
                    channel.write(Buffer.from([0]));
                }
            });

            channel.on('close', () => finish(0));
            channel.on('end', () => finish(0));
            channel.on('error', (error) => {
                logger.error('SCP 上传通道错误', { sessionId, error: error.message });
                finish(1);
            });
        });
    }

    return new Promise((resolve) => {
        let settled = false;
        const stat = virtualFS.statPath(sessionId, parsed.target);
        const finish = (exitCode = 0) => {
            if (settled) {
                return;
            }
            settled = true;
            finalizeExecChannel(channel, exitCode);
            resolve();
        };

        if (!stat.success || stat.node.type !== 'file') {
            sendScpError(channel, 'No such file');
            finish(1);
            return;
        }

        const fileResult = virtualFS.readFile(sessionId, stat.fullPath);
        if (!fileResult.success) {
            sendScpError(channel, 'Failed to read file');
            finish(1);
            return;
        }

        const fileData = Buffer.from(fileResult.content || '', 'latin1');
        const fileName = path.posix.basename(stat.fullPath);
        const fileHeader = `C0644 ${fileData.length} ${fileName}\n`;
        let phase = 'wait_init_ack';

        channel.on('data', (chunk) => {
            for (const byte of Buffer.from(chunk)) {
                if (byte !== 0) {
                    continue;
                }

                if (phase === 'wait_init_ack') {
                    channel.write(fileHeader);
                    phase = 'wait_header_ack';
                    continue;
                }

                if (phase === 'wait_header_ack') {
                    channel.write(fileData);
                    channel.write(Buffer.from([0]));
                    phase = 'wait_data_ack';
                    continue;
                }

                if (phase === 'wait_data_ack') {
                    logReportEvent(sessionId, 'scp_file_transfer', command, 'ok', {
                        protocol: 'scp',
                        event: 'file_transfer',
                        direction: 'download',
                        filePath: stat.fullPath,
                        fileName,
                        fileSize: fileData.length,
                        fileHash: crypto.createHash('sha256').update(fileData).digest('hex'),
                        status: 'success'
                    });
                    finish(0);
                    return;
                }
            }
        });

        channel.on('close', () => finish(0));
        channel.on('end', () => finish(0));
        channel.on('error', (error) => {
            logger.error('SCP 下载通道错误', { sessionId, error: error.message });
            finish(1);
        });
    });
}

async function handleExecChannel(channel, sessionId, command) {
    ensureRuntimeSession(sessionId);
    const parsed = parseScpCommand(command);
    if (parsed.isScp && (parsed.isUpload || parsed.isDownload)) {
        await handleScpChannel(channel, sessionId, command);
        return;
    }

    try {
        await executeCommand(sessionId, channel, command);
    } catch (error) {
        logger.error('exec 命令执行失败', { sessionId, command, error: error.message, stack: error.stack });
        channel.write('Internal error\r\n');
    }
    channel.close();
}

const sshServer = new Server(
    { hostKeys: [getHostKey(logger)] },
    (client) => {
        const sessionId = createSessionId();
        const socket = client?._sock;
        const remoteAddress = socket?.remoteAddress || 'unknown';
        const remotePort = socket?.remotePort || 0;
        const localAddress = socket?.localAddress || HOST;
        const localPort = socket?.localPort || PORT;

        const MAX_CONNECTIONS_PER_IP = config.ssh?.maxConnectionsPerIp || 10;
        const currentIpCount = connectionsByIP.get(remoteAddress) || 0;
        if (currentIpCount >= MAX_CONNECTIONS_PER_IP) {
            logger.warn('达到单IP最大连接数，拒绝连接', { remoteAddress, count: currentIpCount });
            client.end();
            return;
        }
        connectionsByIP.set(remoteAddress, currentIpCount + 1);

        activeSessions.set(sessionId, {
            sessionId,
            startTime: Date.now(),
            remoteAddress,
            remotePort,
            localAddress,
            localPort,
            username: WINDOWS_PROFILE.defaultUser,
            requestedUsername: WINDOWS_PROFILE.defaultUser,
            channelCount: 0,
            runtimeReady: false,
            closed: false,
            finalized: false,
            inputHistory: [],
            historyCursor: null
        });

        logger.logConnection(sessionId, { remoteAddress, remotePort });

        client.on('authentication', (ctx) => {
            const state = getSessionState(sessionId);
            const requestedUsername = ctx.username || WINDOWS_PROFILE.defaultUser;
            const sessionUsername = resolveWindowsAccountName(requestedUsername);
            if (state) {
                state.requestedUsername = requestedUsername;
                state.username = sessionUsername;
            }

            const password = ctx.method === 'password' ? (ctx.password || '') : '(non-password)';
            logger.logAuth(sessionId, requestedUsername, password, remoteAddress, true, ctx.method);
            const trapHost = state?.localAddress || HOST;
            const trapPort = state?.localPort || PORT;
            const loginCmd = trapPort === 22
                ? `ssh ${requestedUsername}@${trapHost}`
                : `ssh ${requestedUsername}@${trapHost} -p ${trapPort}`;
            const loginRequest = `${loginCmd}\npassword: ${password}`;
            logReportEvent(sessionId, 'connection', loginRequest, '');
            ctx.accept();
        });

        client.on('ready', () => {
            logger.info('客户端认证成功', { sessionId });

            client.on('session', (accept) => {
                const session = accept();

                session.on('pty', (acceptPty) => {
                    if (acceptPty) {
                        acceptPty();
                    }
                });

                session.on('env', (acceptEnv) => {
                    if (acceptEnv) {
                        acceptEnv();
                    }
                });

                session.on('shell', (acceptShell) => {
                    const channel = acceptShell();
                    registerChannel(sessionId);
                    handleShellChannel(channel, sessionId);
                });

                session.on('exec', (acceptExec, _rejectExec, info) => {
                    const channel = acceptExec();
                    registerChannel(sessionId);
                    handleExecChannel(channel, sessionId, info.command).finally(() => {
                        unregisterChannel(sessionId, 'exec_close');
                    });
                });

                session.on('sftp', (acceptSftp) => {
                    const sftp = acceptSftp();
                    registerChannel(sessionId);
                    handleSftpChannel(sftp, sessionId);

                    sftp.on('end', () => {
                        // Complete SSH channel EOF handshake promptly to avoid client-side hangs.
                        if (!sftp.destroyed && !sftp.writableEnded) {
                            sftp.end();
                        }
                    });

                    sftp.on('close', () => {
                        unregisterChannel(sessionId, 'sftp_close');
                    });
                });
            });
        });

        client.on('error', (error) => {
            logger.error('客户端错误', { sessionId, error: error.message });
            const errState = getSessionState(sessionId);
            if (errState) {
                errState.closed = true;
                if (errState.channelCount === 0) {
                    finalizeSession(sessionId, 'client_error');
                }
            }
        });

        client.on('close', () => {
            const state = getSessionState(sessionId);
            if (state) {
                state.closed = true;
                if (state.channelCount === 0) {
                    finalizeSession(sessionId, 'client_close');
                }
            }
            logger.info('客户端连接关闭', { sessionId });
        });
    }
);

sshServer.listen(PORT, HOST, () => {
    logger.info('SSH 蜜罐服务启动成功', {
        host: HOST,
        port: PORT,
        aiEnabled: aiService.isEnabled(),
        logDirectory: config.logging?.directory || './logs'
    });
    console.log(`SSH honeypot listening on ${HOST}:${PORT}`);

    if (aiService.isEnabled()) {
        aiService.warmup().catch((error) => {
            logger.warn('AI 预热失败', { error: error.message });
        });
    }
});

function shutdown(signal) {
    logger.info('收到关闭信号，开始停止服务', { signal });
    sshServer.close(() => {
        for (const sessionId of activeSessions.keys()) {
            finalizeSession(sessionId, 'server_shutdown');
        }
        logger.info('服务器已关闭');
        process.exit(0);
    });
}

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));

process.on('uncaughtException', (error) => {
    logger.error('未捕获异常', { error: error.message, stack: error.stack });
});

process.on('unhandledRejection', (reason) => {
    logger.error('未处理 Promise 拒绝', { reason: String(reason) });
});
