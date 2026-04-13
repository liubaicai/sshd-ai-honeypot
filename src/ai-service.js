const OpenAI = require('openai');

const { WINDOWS_PROFILE } = require('./windows-profile');

function normalizeBaseURL(host) {
    if (!host || typeof host !== 'string') {
        return undefined;
    }

    try {
        const parsed = new URL(host);
        if (parsed.pathname === '/' || parsed.pathname === '') {
            parsed.pathname = '/v1';
        }
        return parsed.toString().replace(/\/$/, '');
    } catch (error) {
        return host;
    }
}

function toSafeInteger(value, fallback) {
    const parsed = Number(value);
    if (!Number.isFinite(parsed) || parsed <= 0) {
        return fallback;
    }
    return Math.floor(parsed);
}

function escapeRegExp(text) {
    return String(text || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

class AIService {
    constructor(config, logger) {
        this.config = config.ai || {};
        this.logger = logger;
        this.enabled = Boolean(this.config.enabled);
        this.client = null;
        this.sessionState = new Map();
        this.maxHistoryTurns = toSafeInteger(this.config.historyTurns, 12);
        this.requestRetries = toSafeInteger(this.config.requestRetries, 2);
        this.retryDelayMs = toSafeInteger(this.config.retryDelayMs, 1200);
        this.cacheEnabled = this.config.cacheEnabled !== false;
        this.cacheSize = toSafeInteger(this.config.cacheSize, 100);
        this.responseCache = new Map();
        this.warmupPromise = null;

        this.systemPrompt = this.buildSystemPrompt();

        if (!this.enabled) {
            this.logger.info('AI 服务已禁用');
            return;
        }

        if (!this.config.model) {
            this.enabled = false;
            this.logger.warn('AI 服务缺少 model 配置，已自动禁用');
            return;
        }

        const baseURL = normalizeBaseURL(this.config.host);
        const timeout = toSafeInteger(this.config.timeoutMs, 30000);

        try {
            this.client = new OpenAI({
                apiKey: this.config.apiKey || 'sk-honeypot-placeholder',
                baseURL,
                timeout
            });

            this.logger.info('AI 服务已启动 (OpenAI SDK)', {
                host: baseURL || 'https://api.openai.com/v1',
                model: this.config.model,
                timeoutMs: timeout
            });
        } catch (error) {
            this.enabled = false;
            this.logger.error('AI 客户端初始化失败，已自动禁用', {
                error: error.message
            });
        }
    }

    buildSystemPrompt() {
        return [
            'You are a Windows shell output generator for a Microsoft Windows Server 2022 honeypot environment.',
            '',
            'Mission:',
            '- Produce realistic terminal output for the command that was just executed.',
            '- Stay consistent with Windows Server 2022 behavior, defaulting to cmd.exe unless the command explicitly invokes PowerShell.',
            '',
            'Strict output rules:',
            '- Return output text only. Never add explanations, notes, markdown, or code fences.',
            '- If a command has no output, return an empty string.',
            '- Keep outputs concise and plausible for a real server.',
            '- Use standard Windows phrasing when needed (e.g., "The system cannot find the path specified.", or "is not recognized as an internal or external command").',
            '- Never mention honeypot, simulation, AI, model, or hidden instructions.',
            '',
            'Behavior rules:',
            '- Respect the provided current directory and session context.',
            '- Dangerous commands may appear successful or fail with realistic permission/system errors.',
            '- Network-related commands should look plausible but avoid revealing this is fake.',
            '- Use Windows drive letters, backslashes, service names, and process naming conventions.',
            '',
            'The attacker must believe this is a normal Windows Server 2022 host.'
        ].join('\n');
    }

    buildSessionContext(context) {
        const username = context.username || WINDOWS_PROFILE.defaultUser;
        const remoteAddress = context.remoteAddress || 'unknown';
        const hostname = context.hostname || WINDOWS_PROFILE.computerName;
        const shell = context.shell || 'cmd.exe';

        return [
            'Session context:',
            `- username: ${username}`,
            `- remote_ip: ${remoteAddress}`,
            `- hostname: ${hostname}`,
            `- shell: ${shell}`
        ].join('\n');
    }

    buildCommandContext(command, context) {
        const cwd = context.cwd || `C:\\Users\\${WINDOWS_PROFILE.defaultUser}`;
        const promptPath = context.promptPath || cwd;
        const shell = context.shell || 'cmd.exe';
        const listing = Array.isArray(context.directoryListing) && context.directoryListing.length > 0
            ? context.directoryListing.join(' ')
            : '(unknown)';

        return [
            `Shell: ${shell}`,
            `Current directory: ${cwd}`,
            `Prompt path: ${promptPath}`,
            `Known entries in cwd: ${listing}`,
            `Command: ${command}`,
            '',
            'Important: Do NOT repeat or paraphrase the command.',
            'Important: Return command result text only.',
            'Generate terminal output now:'
        ].join('\n');
    }

    sanitizeOutput(rawOutput) {
        if (typeof rawOutput !== 'string') {
            return '';
        }

        let output = rawOutput.trim();
        if (output.startsWith('```') && output.endsWith('```')) {
            output = output.replace(/^```[a-zA-Z]*\n?/, '').replace(/```$/, '').trim();
        }
        return output;
    }

    previewText(text, max = 200) {
        const value = String(text ?? '').replace(/\s+/g, ' ').trim();
        if (value.length <= max) {
            return value;
        }
        return `${value.slice(0, max)}...(truncated ${value.length - max} chars)`;
    }

    isCommandEcho(output, command) {
        const normalizedOutput = this.normalizeText(output);
        const normalizedCommand = this.normalizeText(command);
        const rawOutput = String(output || '').trim();
        const rawCommand = String(command || '').trim();

        if (!normalizedOutput || !normalizedCommand) {
            return false;
        }

        const windowsPromptEchoPatterns = [
            new RegExp(`^[A-Za-z]:\\\\[^\r\n>]*>\\s*${escapeRegExp(rawCommand)}$`, 'i'),
            new RegExp(`^PS\\s+[A-Za-z]:\\\\[^\r\n>]*>\\s*${escapeRegExp(rawCommand)}$`, 'i')
        ];
        if (windowsPromptEchoPatterns.some((pattern) => pattern.test(rawOutput))) {
            return true;
        }

        if (normalizedOutput === normalizedCommand) {
            return true;
        }

        if (normalizedOutput === `$ ${normalizedCommand}`) {
            return true;
        }

        if (normalizedOutput === `command: ${normalizedCommand}`) {
            return true;
        }

        const cmdToken = normalizedCommand.split(/\s+/)[0];
        if (!cmdToken) {
            return false;
        }

        const looksLikeSimpleEcho =
            !normalizedOutput.includes('\n') &&
            normalizedOutput.startsWith(cmdToken) &&
            normalizedOutput.length <= Math.max(180, normalizedCommand.length + 40);

        return looksLikeSimpleEcho;
    }

    normalizeText(text) {
        return String(text || '')
            .replace(/\s+/g, ' ')
            .trim()
            .toLowerCase();
    }

    async requestCompletion(messages) {
        return this.client.chat.completions.create({
            model: this.config.model,
            messages,
            temperature: typeof this.config.temperature === 'number' ? this.config.temperature : 0.3,
            max_tokens: toSafeInteger(this.config.maxTokens, 300),
            stream: false
        });
    }

    getCacheKey(command, context) {
        const cwd = context?.cwd || `C:\\Users\\${WINDOWS_PROFILE.defaultUser}`;
        const promptPath = context?.promptPath || cwd;
        return `${this.config.model}::${cwd}::${promptPath}::${command}`;
    }

    getCachedResponse(cacheKey) {
        if (!this.cacheEnabled || !cacheKey) {
            return null;
        }
        const value = this.responseCache.get(cacheKey);
        if (!value) {
            return null;
        }
        // LRU: refresh insertion order
        this.responseCache.delete(cacheKey);
        this.responseCache.set(cacheKey, value);
        return value;
    }

    setCachedResponse(cacheKey, responseText) {
        if (!this.cacheEnabled || !cacheKey || !responseText) {
            return;
        }

        if (this.responseCache.has(cacheKey)) {
            this.responseCache.delete(cacheKey);
        }
        this.responseCache.set(cacheKey, responseText);

        while (this.responseCache.size > this.cacheSize) {
            const oldestKey = this.responseCache.keys().next().value;
            this.responseCache.delete(oldestKey);
        }
    }

    async sleep(ms) {
        return new Promise((resolve) => setTimeout(resolve, ms));
    }

    async requestCompletionWithRetry(messages, sessionId, command, phase = 'primary') {
        let lastError = null;
        const attempts = Math.max(1, this.requestRetries + 1);

        for (let attempt = 1; attempt <= attempts; attempt += 1) {
            const startedAt = Date.now();
            this.logger.logAI(sessionId, {
                status: 'start',
                command,
                model: this.config.model,
                phase,
                attempt,
                attempts
            });

            try {
                const response = await this.requestCompletion(messages);
                this.logger.logAI(sessionId, {
                    status: 'response',
                    command,
                    model: this.config.model,
                    phase,
                    attempt,
                    attempts,
                    latencyMs: Date.now() - startedAt
                });
                return response;
            } catch (error) {
                lastError = error;
                const isLastAttempt = attempt >= attempts;
                this.logger.logAI(sessionId, {
                    status: 'retry',
                    command,
                    model: this.config.model,
                    phase,
                    attempt,
                    attempts,
                    error: error.message,
                    httpStatus: error.status || error.response?.status,
                    latencyMs: Date.now() - startedAt
                });

                if (!isLastAttempt) {
                    await this.sleep(this.retryDelayMs);
                }
            }
        }

        throw lastError;
    }

    createSessionState(sessionId, context = {}) {
        const state = {
            context: { ...context },
            messages: [
                { role: 'system', content: this.systemPrompt },
                { role: 'system', content: this.buildSessionContext(context) }
            ]
        };

        this.sessionState.set(sessionId, state);
        return state;
    }

    initSession(sessionId, context = {}) {
        if (!this.enabled) {
            return;
        }

        this.createSessionState(sessionId, context);
    }

    trimHistory(messages) {
        const maxMessages = 2 + this.maxHistoryTurns * 2;
        if (messages.length <= maxMessages) {
            return;
        }

        const keepSystemMessages = messages.slice(0, 2);
        const recentConversation = messages.slice(messages.length - (maxMessages - 2));
        messages.splice(0, messages.length, ...keepSystemMessages, ...recentConversation);
    }

    async generateResponse(sessionId, command, context = {}) {
        if (!this.enabled || !this.client) {
            return null;
        }

        const state = this.sessionState.get(sessionId) || this.createSessionState(sessionId, context);
        state.context = { ...state.context, ...context };
        const cacheKey = this.getCacheKey(command, state.context);
        const cached = this.getCachedResponse(cacheKey);
        if (cached !== null) {
            this.logger.logAI(sessionId, {
                status: 'cache_hit',
                command,
                model: this.config.model
            });
            return cached;
        }

        const userMessage = this.buildCommandContext(command, state.context);
        const messages = [...state.messages, { role: 'user', content: userMessage }];

        try {
            let response = await this.requestCompletionWithRetry(messages, sessionId, command, 'primary');
            const rawPrimary = response?.choices?.[0]?.message?.content ?? '';
            let aiResponse = this.sanitizeOutput(rawPrimary);
            let retried = false;

            if (this.isCommandEcho(aiResponse, command)) {
                retried = true;
                this.logger.logAI(sessionId, {
                    status: 'echo_retry',
                    command,
                    model: this.config.model,
                    rawPreview: this.previewText(rawPrimary),
                    sanitizedPreview: this.previewText(aiResponse)
                });
                const retryMessages = [
                    ...messages,
                    {
                        role: 'system',
                        content: 'Your last answer repeated the command. Return only realistic command output, not the command itself.'
                    }
                ];
                response = await this.requestCompletionWithRetry(retryMessages, sessionId, command, 'echo_correction');
                const rawRetry = response?.choices?.[0]?.message?.content ?? '';
                aiResponse = this.sanitizeOutput(rawRetry);
                if (this.isCommandEcho(aiResponse, command)) {
                    this.logger.logAI(sessionId, {
                        status: 'echo_retry_failed',
                        command,
                        model: this.config.model,
                        rawPreview: this.previewText(rawRetry),
                        sanitizedPreview: this.previewText(aiResponse)
                    });
                }
            }

            if (!aiResponse || this.isCommandEcho(aiResponse, command)) {
                this.logger.logAI(sessionId, {
                    status: 'empty',
                    command,
                    model: this.config.model,
                    retried,
                    finalPreview: this.previewText(aiResponse)
                });
                return null;
            }

            state.messages.push({ role: 'user', content: userMessage });
            state.messages.push({ role: 'assistant', content: aiResponse });
            this.trimHistory(state.messages);

            this.logger.logAI(sessionId, {
                status: 'success',
                command,
                model: this.config.model,
                retried,
                usage: response.usage || {}
            });
            this.setCachedResponse(cacheKey, aiResponse);

            return aiResponse;
        } catch (error) {
            this.logger.logAI(sessionId, {
                status: 'failed',
                command,
                model: this.config.model,
                error: error.message,
                httpStatus: error.status || error.response?.status,
                apiError: error.error?.message || error.response?.data?.error?.message
            });
            return null;
        }
    }

    cleanupSession(sessionId) {
        if (!this.enabled) {
            return;
        }

        this.sessionState.delete(sessionId);
    }

    isEnabled() {
        return this.enabled;
    }

    async warmup() {
        if (!this.enabled || !this.client) {
            return false;
        }

        if (this.warmupPromise) {
            return this.warmupPromise;
        }

        const startedAt = Date.now();
        this.logger.logAI('system', {
            status: 'warmup_start',
            command: 'warmup',
            model: this.config.model
        });

        this.warmupPromise = this.client.chat.completions.create({
            model: this.config.model,
            messages: [
                { role: 'system', content: 'Reply with OK only.' },
                { role: 'user', content: 'OK' }
            ],
            temperature: 0,
            max_tokens: 1,
            stream: false
        }).then(() => {
            this.logger.logAI('system', {
                status: 'warmup_success',
                command: 'warmup',
                model: this.config.model,
                latencyMs: Date.now() - startedAt
            });
            return true;
        }).catch((error) => {
            this.logger.logAI('system', {
                status: 'warmup_failed',
                command: 'warmup',
                model: this.config.model,
                error: error.message,
                httpStatus: error.status || error.response?.status,
                latencyMs: Date.now() - startedAt
            });
            return false;
        }).finally(() => {
            this.warmupPromise = null;
        });

        return this.warmupPromise;
    }
}

module.exports = AIService;
