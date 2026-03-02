class CommandHandler {
    constructor(filesystem, aiService, logger, config = {}) {
        this.fs = filesystem;
        this.ai = aiService;
        this.logger = logger;
        this.hostname = 'honeypot';
        this.commandHistory = new Map();
        this.startedAt = Date.now();
        this.pureAIMode = Boolean(config.ai?.pureMode);
    }

    async handleCommand(sessionId, rawCommand) {
        const commandLine = String(rawCommand || '').trim();
        if (!commandLine) {
            return { command: '', output: '', source: 'empty', aiGenerated: false, exitCode: 0 };
        }

        this.recordHistory(sessionId, commandLine);
        const segments = this.splitCommandLine(commandLine);
        const finalOutputs = [];
        let aiGenerated = false;
        let exitCode = 0;
        let source = 'builtin';
        let pipeBuffer = null;

        for (let i = 0; i < segments.length; i += 1) {
            const { cmd, joiner } = segments[i];
            const prevJoiner = i > 0 ? segments[i - 1].joiner : null;

            if (prevJoiner === '&&' && exitCode !== 0) {
                pipeBuffer = null;
                continue;
            }
            if (prevJoiner === '||' && exitCode === 0) {
                pipeBuffer = null;
                continue;
            }

            const result = pipeBuffer !== null
                ? await this.executeSingleWithStdin(sessionId, cmd, pipeBuffer)
                : await this.executeSingle(sessionId, cmd);

            aiGenerated = aiGenerated || result.aiGenerated;
            exitCode = result.exitCode;
            source = result.source;

            if (joiner === '|') {
                pipeBuffer = result.output || '';
            } else {
                pipeBuffer = null;
                if (result.output) {
                    finalOutputs.push(result.output);
                }
            }
        }

        return {
            command: commandLine,
            output: finalOutputs.join('\n'),
            source: aiGenerated ? 'ai' : source,
            aiGenerated,
            exitCode
        };
    }

    async executeSingle(sessionId, commandText) {
        const tokens = this.expandAlias(this.tokenize(commandText));
        if (tokens.length === 0) {
            return { output: '', source: 'empty', aiGenerated: false, exitCode: 0 };
        }

        const cmd = tokens[0];
        const args = tokens.slice(1);

        if (this.pureAIMode && this.ai.isEnabled()) {
            const context = { ...this.fs.getSessionContext(sessionId), hostname: this.hostname };
            const aiOutput = await this.ai.generateResponse(sessionId, commandText, context);
            if (aiOutput !== null) {
                return { output: aiOutput, source: 'ai', aiGenerated: true, exitCode: 0 };
            }
        }

        const builtin = this.handleBuiltin(sessionId, cmd, args);
        if (builtin) {
            return builtin;
        }

        const fsResult = this.handleFilesystem(sessionId, cmd, args);
        if (fsResult) {
            return fsResult;
        }

        const special = this.handleSpecial(sessionId, cmd, args);
        if (special) {
            return special;
        }

        if (this.ai.isEnabled()) {
            const context = { ...this.fs.getSessionContext(sessionId), hostname: this.hostname };
            const aiOutput = await this.ai.generateResponse(sessionId, commandText, context);
            if (aiOutput !== null) {
                return { output: aiOutput, source: 'ai', aiGenerated: true, exitCode: 0 };
            }
        }

        return { output: `bash: ${cmd}: command not found`, source: 'not_found', aiGenerated: false, exitCode: 127 };
    }

    expandAlias(tokens) {
        if (!tokens.length) {
            return tokens;
        }

        if (tokens[0] === 'll') {
            return ['ls', '-la', ...tokens.slice(1)];
        }

        return tokens;
    }

    handleBuiltin(sessionId, cmd, args) {
        const user = this.fs.getCurrentUser(sessionId);
        switch (cmd) {
            case 'whoami':
                return { output: user, source: 'builtin', aiGenerated: false, exitCode: 0 };
            case 'id':
                return { output: `uid=1000(${user}) gid=1000(${user}) groups=1000(${user}),27(sudo)`, source: 'builtin', aiGenerated: false, exitCode: 0 };
            case 'hostname':
                return { output: this.hostname, source: 'builtin', aiGenerated: false, exitCode: 0 };
            case 'date':
                return { output: new Date().toString(), source: 'builtin', aiGenerated: false, exitCode: 0 };
            case 'uptime':
                return { output: this.mockUptime(), source: 'builtin', aiGenerated: false, exitCode: 0 };
            case 'uname':
                if (args.includes('-a')) {
                    return { output: `Linux ${this.hostname} 5.15.0-91-generic #101-Ubuntu SMP x86_64 GNU/Linux`, source: 'builtin', aiGenerated: false, exitCode: 0 };
                }
                return { output: 'Linux', source: 'builtin', aiGenerated: false, exitCode: 0 };
            case 'echo': {
                const withoutNewLine = args[0] === '-n';
                return { output: (withoutNewLine ? args.slice(1) : args).join(' '), source: 'builtin', aiGenerated: false, exitCode: 0 };
            }
            case 'clear':
                return { output: '\x1b[2J\x1b[H', source: 'builtin', aiGenerated: false, exitCode: 0 };
            case 'history':
                return { output: this.renderHistory(sessionId), source: 'builtin', aiGenerated: false, exitCode: 0 };
            case 'env':
                return {
                    output: [
                        `USER=${user}`,
                        `HOME=/home/${user}`,
                        'SHELL=/bin/bash',
                        `PWD=${this.fs.getCurrentDir(sessionId)}`,
                        'TERM=xterm-256color'
                    ].join('\n'),
                    source: 'builtin',
                    aiGenerated: false,
                    exitCode: 0
                };
            case 'groups':
                return {
                    output: `${user} : ${user} sudo`,
                    source: 'builtin',
                    aiGenerated: false,
                    exitCode: 0
                };
            case 'which':
                return {
                    output: this.resolveWhich(args),
                    source: 'builtin',
                    aiGenerated: false,
                    exitCode: args.length > 0 ? 0 : 1
                };
            case 'printf':
                return {
                    output: args.join(' ').replace(/\\n/g, '\n').replace(/\\t/g, '\t'),
                    source: 'builtin',
                    aiGenerated: false,
                    exitCode: 0
                };
            default:
                return null;
        }
    }

    handleFilesystem(sessionId, cmd, args) {
        switch (cmd) {
            case 'pwd':
                return { output: this.fs.getCurrentDir(sessionId), source: 'filesystem', aiGenerated: false, exitCode: 0 };
            case 'ls': {
                const { flags, values } = this.parseOptions(args);
                const targets = values.length ? values : ['.'];
                const outputs = [];
                let exitCode = 0;

                for (let i = 0; i < targets.length; i += 1) {
                    const target = targets[i];
                    const result = this.fs.listDirectory(sessionId, target, { all: flags.has('a'), long: flags.has('l') });
                    this.logFilesystem(sessionId, 'ls', target, result.success, result.error || null);
                    if (!result.success) {
                        exitCode = 1;
                        outputs.push(result.error);
                        continue;
                    }
                    if (targets.length > 1) {
                        if (i > 0) outputs.push('');
                        outputs.push(`${target}:`);
                    }
                    outputs.push(result.output);
                }

                return { output: outputs.join('\n'), source: 'filesystem', aiGenerated: false, exitCode };
            }
            case 'cd': {
                const result = this.fs.changeDirectory(sessionId, args[0] || '~');
                this.logFilesystem(sessionId, 'cd', args[0] || '~', result.success, result.error || null);
                return { output: result.success ? '' : result.error, source: 'filesystem', aiGenerated: false, exitCode: result.success ? 0 : 1 };
            }
            case 'cat': {
                if (!args.length) {
                    return { output: 'cat: missing file operand', source: 'filesystem', aiGenerated: false, exitCode: 1 };
                }
                const outputs = [];
                let exitCode = 0;
                for (const file of args) {
                    const result = this.fs.readFile(sessionId, file);
                    this.logFilesystem(sessionId, 'cat', file, result.success, result.error || null);
                    if (!result.success) {
                        exitCode = 1;
                        outputs.push(result.error);
                    } else {
                        outputs.push(result.content);
                    }
                }
                return { output: outputs.join('\n'), source: 'filesystem', aiGenerated: false, exitCode };
            }
            case 'touch': {
                if (!args.length) {
                    return { output: 'touch: missing file operand', source: 'filesystem', aiGenerated: false, exitCode: 1 };
                }
                const errors = [];
                for (const file of args) {
                    const result = this.fs.createFile(sessionId, file);
                    this.logFilesystem(sessionId, 'touch', file, result.success, result.error || null);
                    if (!result.success) errors.push(result.error);
                }
                return { output: errors.join('\n'), source: 'filesystem', aiGenerated: false, exitCode: errors.length ? 1 : 0 };
            }
            case 'mkdir': {
                if (!args.length) {
                    return { output: 'mkdir: missing operand', source: 'filesystem', aiGenerated: false, exitCode: 1 };
                }
                const { flags, values } = this.parseOptions(args);
                const errors = [];
                for (const dir of values) {
                    const result = this.fs.createDirectory(sessionId, dir, { parents: flags.has('p') });
                    this.logFilesystem(sessionId, 'mkdir', dir, result.success, result.error || null);
                    if (!result.success) errors.push(result.error);
                }
                return { output: errors.join('\n'), source: 'filesystem', aiGenerated: false, exitCode: errors.length ? 1 : 0 };
            }
            case 'rm': {
                if (!args.length) {
                    return { output: 'rm: missing operand', source: 'filesystem', aiGenerated: false, exitCode: 1 };
                }
                const { flags, values } = this.parseOptions(args);
                const errors = [];
                for (const target of values) {
                    const result = this.fs.remove(sessionId, target, {
                        recursive: flags.has('r') || flags.has('R'),
                        force: flags.has('f')
                    });
                    this.logFilesystem(sessionId, 'rm', target, result.success, result.error || null);
                    if (!result.success) errors.push(result.error);
                }
                return { output: errors.join('\n'), source: 'filesystem', aiGenerated: false, exitCode: errors.length ? 1 : 0 };
            }
            case 'cp': {
                const { flags, values } = this.parseOptions(args);
                if (values.length < 2) {
                    return { output: "cp: missing destination file operand after source", source: 'filesystem', aiGenerated: false, exitCode: 1 };
                }
                const destination = values[values.length - 1];
                const sources = values.slice(0, -1);
                const errors = [];
                for (const source of sources) {
                    const result = this.fs.copy(sessionId, source, destination, { recursive: flags.has('r') || flags.has('R') });
                    this.logFilesystem(sessionId, 'cp', `${source} -> ${destination}`, result.success, result.error || null);
                    if (!result.success) errors.push(result.error);
                }
                return { output: errors.join('\n'), source: 'filesystem', aiGenerated: false, exitCode: errors.length ? 1 : 0 };
            }
            case 'mv': {
                if (args.length < 2) {
                    return { output: "mv: missing destination file operand after source", source: 'filesystem', aiGenerated: false, exitCode: 1 };
                }
                const destination = args[args.length - 1];
                const sources = args.slice(0, -1);
                const errors = [];
                for (const source of sources) {
                    const result = this.fs.move(sessionId, source, destination);
                    this.logFilesystem(sessionId, 'mv', `${source} -> ${destination}`, result.success, result.error || null);
                    if (!result.success) errors.push(result.error);
                }
                return { output: errors.join('\n'), source: 'filesystem', aiGenerated: false, exitCode: errors.length ? 1 : 0 };
            }
            case 'find': {
                let searchPath = '.';
                let name = '*';
                let type = null;
                for (let i = 0; i < args.length; i += 1) {
                    if (args[i] === '-name' && args[i + 1]) {
                        name = args[i + 1];
                        i += 1;
                    } else if (args[i] === '-type' && args[i + 1]) {
                        type = args[i + 1];
                        i += 1;
                    } else if (!args[i].startsWith('-')) {
                        searchPath = args[i];
                    }
                }
                const result = this.fs.find(sessionId, searchPath, { name, type });
                this.logFilesystem(sessionId, 'find', searchPath, result.success, result.error || null);
                return { output: result.success ? result.output : result.error, source: 'filesystem', aiGenerated: false, exitCode: result.success ? 0 : 1 };
            }
            case 'head':
            case 'tail': {
                if (!args.length) {
                    return { output: `${cmd}: missing file operand`, source: 'filesystem', aiGenerated: false, exitCode: 1 };
                }
                let count = 10;
                let filePath = null;
                for (let i = 0; i < args.length; i += 1) {
                    const arg = args[i];
                    if (arg === '-n' && args[i + 1]) {
                        const parsed = Number(args[i + 1]);
                        if (Number.isFinite(parsed) && parsed > 0) {
                            count = Math.floor(parsed);
                        }
                        i += 1;
                        continue;
                    }
                    if (!arg.startsWith('-') || arg === '-') {
                        filePath = arg;
                    }
                }
                if (!filePath) {
                    return { output: `${cmd}: missing file operand`, source: 'filesystem', aiGenerated: false, exitCode: 1 };
                }

                const result = this.fs.readFile(sessionId, filePath);
                this.logFilesystem(sessionId, cmd, filePath, result.success, result.error || null);
                if (!result.success) {
                    return { output: result.error, source: 'filesystem', aiGenerated: false, exitCode: 1 };
                }

                const lines = String(result.content || '').split('\n');
                const selected = cmd === 'head' ? lines.slice(0, count) : lines.slice(-count);
                return { output: selected.join('\n'), source: 'filesystem', aiGenerated: false, exitCode: 0 };
            }
            case 'wc': {
                if (!args.length) {
                    return { output: 'wc: missing operand', source: 'filesystem', aiGenerated: false, exitCode: 1 };
                }
                let exitCode = 0;
                const outputs = [];
                for (const filePath of args.filter((x) => !x.startsWith('-'))) {
                    const result = this.fs.readFile(sessionId, filePath);
                    this.logFilesystem(sessionId, 'wc', filePath, result.success, result.error || null);
                    if (!result.success) {
                        exitCode = 1;
                        outputs.push(result.error);
                        continue;
                    }
                    const content = String(result.content || '');
                    const lines = content.length ? content.split('\n').length - 1 : 0;
                    const words = content.trim() ? content.trim().split(/\s+/).length : 0;
                    const bytes = Buffer.byteLength(content, 'utf8');
                    outputs.push(`${String(lines).padStart(7, ' ')} ${String(words).padStart(7, ' ')} ${String(bytes).padStart(7, ' ')} ${filePath}`);
                }
                return { output: outputs.join('\n'), source: 'filesystem', aiGenerated: false, exitCode };
            }
            case 'grep': {
                const { flags: grepFlags, values: grepValues } = this.parseOptions(args);
                if (grepValues.length < 2) {
                    return { output: 'grep: usage: grep PATTERN FILE...', source: 'filesystem', aiGenerated: false, exitCode: 2 };
                }
                const pattern = grepValues[0];
                const files = grepValues.slice(1);
                let regex;
                try {
                    regex = new RegExp(pattern, grepFlags.has('i') ? 'i' : '');
                } catch {
                    return { output: `grep: invalid regular expression: ${pattern}`, source: 'filesystem', aiGenerated: false, exitCode: 2 };
                }
                let exitCode = 1;
                const outputs = [];
                for (const filePath of files) {
                    const result = this.fs.readFile(sessionId, filePath);
                    this.logFilesystem(sessionId, 'grep', filePath, result.success, result.error || null);
                    if (!result.success) {
                        outputs.push(result.error);
                        continue;
                    }
                    const lines = String(result.content || '').split('\n');
                    for (const line of lines) {
                        if (regex.test(line)) {
                            outputs.push(files.length > 1 ? `${filePath}:${line}` : line);
                            exitCode = 0;
                        }
                    }
                }
                return { output: outputs.join('\n'), source: 'filesystem', aiGenerated: false, exitCode };
            }
            case 'chmod':
                if (!args.length) {
                    return { output: 'chmod: missing operand', source: 'filesystem', aiGenerated: false, exitCode: 1 };
                }
                return { output: '', source: 'filesystem', aiGenerated: false, exitCode: 0 };
            case 'chown':
                if (!args.length) {
                    return { output: 'chown: missing operand', source: 'filesystem', aiGenerated: false, exitCode: 1 };
                }
                return { output: 'chown: changing ownership of files is not permitted', source: 'filesystem', aiGenerated: false, exitCode: 1 };
            default:
                return null;
        }
    }

    handleSpecial(sessionId, cmd, args) {
        const username = this.fs.getCurrentUser(sessionId);
        switch (cmd) {
            case 'ps':
                return { output: this.mockPs(args), source: 'special', aiGenerated: false, exitCode: 0 };
            case 'netstat':
            case 'ss':
                return { output: this.mockNetstat(), source: 'special', aiGenerated: false, exitCode: 0 };
            case 'ifconfig':
            case 'ip':
                return { output: this.mockNetwork(), source: 'special', aiGenerated: false, exitCode: 0 };
            case 'df':
                return { output: this.mockDf(), source: 'special', aiGenerated: false, exitCode: 0 };
            case 'free':
                return { output: this.mockFree(), source: 'special', aiGenerated: false, exitCode: 0 };
            case 'sudo':
                if (args.includes('-l')) {
                    return {
                        output: [
                            `Matching Defaults entries for ${username} on honeypot:`,
                            '    env_reset, mail_badpass, secure_path=/usr/local/sbin\\:/usr/local/bin\\:/usr/sbin\\:/usr/bin\\:/sbin\\:/bin',
                            '',
                            `User ${username} may run the following commands on honeypot:`,
                            '    (ALL : ALL) ALL'
                        ].join('\n'),
                        source: 'special',
                        aiGenerated: false,
                        exitCode: 0
                    };
                }
                return { output: `[sudo] password for ${username}: \nSorry, try again.`, source: 'special', aiGenerated: false, exitCode: 1 };
            case 'wget':
            case 'curl':
                return { output: `Connecting to ${args[0] || 'example.com'}...\nConnection refused`, source: 'special', aiGenerated: false, exitCode: 7 };
            case 'ping':
                return { output: this.mockPing(args), source: 'special', aiGenerated: false, exitCode: 0 };
            case 'nslookup':
                return { output: this.mockNslookup(args), source: 'special', aiGenerated: false, exitCode: 0 };
            case 'dig':
                return { output: this.mockDig(args), source: 'special', aiGenerated: false, exitCode: 0 };
            case 'traceroute':
            case 'tracepath':
                return { output: this.mockTraceroute(args), source: 'special', aiGenerated: false, exitCode: 0 };
            case 'ssh':
                return { output: 'Permission denied (publickey,password).', source: 'special', aiGenerated: false, exitCode: 255 };
            case 'su':
                return { output: 'Password: \nsu: Authentication failure', source: 'special', aiGenerated: false, exitCode: 1 };
            case 'passwd':
                return { output: 'Changing password for user.\nCurrent password: \npasswd: Authentication token manipulation error', source: 'special', aiGenerated: false, exitCode: 1 };
            case 'apt':
            case 'apt-get':
                return {
                    output: 'E: Could not open lock file /var/lib/dpkg/lock-frontend - open (13: Permission denied)\nE: Unable to acquire the dpkg frontend lock (/var/lib/dpkg/lock-frontend), are you root?',
                    source: 'special',
                    aiGenerated: false,
                    exitCode: 100
                };
            case 'systemctl':
                return { output: this.mockSystemctl(args), source: 'special', aiGenerated: false, exitCode: 0 };
            case 'docker':
                return {
                    output: this.mockDocker(args),
                    source: 'special',
                    aiGenerated: false,
                    exitCode: 0
                };
            case 'who':
                return { output: this.mockWho(), source: 'special', aiGenerated: false, exitCode: 0 };
            case 'w':
                return { output: this.mockW(), source: 'special', aiGenerated: false, exitCode: 0 };
            case 'last':
                return { output: this.mockLast(), source: 'special', aiGenerated: false, exitCode: 0 };
            case 'lsb_release':
                return { output: this.mockLsbRelease(args), source: 'special', aiGenerated: false, exitCode: 0 };
            case 'lsblk':
                return { output: this.mockLsblk(), source: 'special', aiGenerated: false, exitCode: 0 };
            case 'lscpu':
                return { output: this.mockLscpu(), source: 'special', aiGenerated: false, exitCode: 0 };
            case 'route':
                return { output: this.mockRoute(), source: 'special', aiGenerated: false, exitCode: 0 };
            case 'crontab':
                return { output: this.mockCrontab(args, username), source: 'special', aiGenerated: false, exitCode: 0 };
            case 'journalctl':
                return { output: this.mockJournalctl(args), source: 'special', aiGenerated: false, exitCode: 0 };
            case 'service':
                return { output: this.mockService(args), source: 'special', aiGenerated: false, exitCode: 0 };
            case 'lsof':
                return { output: this.mockLsof(args), source: 'special', aiGenerated: false, exitCode: 0 };
            case 'ssh-keygen':
                return { output: this.mockSshKeygen(args, username), source: 'special', aiGenerated: false, exitCode: 0 };
            case 'scp':
                return { output: this.mockScp(args), source: 'special', aiGenerated: false, exitCode: 1 };
            case 'rsync':
                return { output: this.mockRsync(args), source: 'special', aiGenerated: false, exitCode: 10 };
            case 'nc':
            case 'netcat':
                return { output: this.mockNetcat(args), source: 'special', aiGenerated: false, exitCode: 0 };
            case 'nmap':
                return { output: this.mockNmap(args), source: 'special', aiGenerated: false, exitCode: 0 };
            case 'nohup':
                return { output: this.mockNohup(args), source: 'special', aiGenerated: false, exitCode: 0 };
            case 'at':
                return { output: this.mockAt(args), source: 'special', aiGenerated: false, exitCode: 0 };
            case 'atq':
                return { output: this.mockAtq(), source: 'special', aiGenerated: false, exitCode: 0 };
            case 'useradd':
            case 'adduser':
                return { output: 'useradd: Permission denied.\nuseradd: cannot lock /etc/passwd; try again later.', source: 'special', aiGenerated: false, exitCode: 1 };
            case 'usermod':
                return { output: 'usermod: Permission denied.\nusermod: cannot lock /etc/passwd; try again later.', source: 'special', aiGenerated: false, exitCode: 1 };
            case 'chattr':
                return { output: 'chattr: Operation not permitted while setting flags on target', source: 'special', aiGenerated: false, exitCode: 1 };
            case 'hostnamectl':
                return { output: this.mockHostnamectl(), source: 'special', aiGenerated: false, exitCode: 0 };
            case 'timedatectl':
                return { output: this.mockTimedatectl(), source: 'special', aiGenerated: false, exitCode: 0 };
            case 'top':
                return { output: this.mockTop(args), source: 'special', aiGenerated: false, exitCode: 0 };
            case 'mount':
                return { output: this.mockMount(), source: 'special', aiGenerated: false, exitCode: 0 };
            case 'dmesg':
                return { output: this.mockDmesg(), source: 'special', aiGenerated: false, exitCode: 0 };
            case 'iptables':
                return { output: this.mockIptables(args), source: 'special', aiGenerated: false, exitCode: 0 };
            case 'ufw':
                return { output: this.mockUfw(args), source: 'special', aiGenerated: false, exitCode: 0 };
            case 'python':
                return { output: 'Python 2.7.18', source: 'special', aiGenerated: false, exitCode: 0 };
            case 'python3':
                return { output: 'Python 3.10.12', source: 'special', aiGenerated: false, exitCode: 0 };
            case 'node':
                return { output: 'v20.11.1', source: 'special', aiGenerated: false, exitCode: 0 };
            case 'npm':
                return { output: '10.2.4', source: 'special', aiGenerated: false, exitCode: 0 };
            case 'git':
                return { output: 'git version 2.43.0', source: 'special', aiGenerated: false, exitCode: 0 };
            case 'docker-compose':
                return { output: 'Docker Compose version v2.24.5', source: 'special', aiGenerated: false, exitCode: 0 };
            case 'kubectl':
                return { output: this.mockKubectl(args), source: 'special', aiGenerated: false, exitCode: 0 };
            case 'exit':
            case 'logout':
                return { output: '', source: 'special', aiGenerated: false, exitCode: 0 };
            default:
                return null;
        }
    }

    parseOptions(args) {
        const flags = new Set();
        const values = [];
        let flagMode = true;
        for (const arg of args) {
            if (flagMode && arg === '--') {
                flagMode = false;
                continue;
            }
            if (flagMode && arg.startsWith('-') && arg.length > 1) {
                for (const ch of arg.slice(1)) flags.add(ch);
                continue;
            }
            values.push(arg);
        }
        return { flags, values };
    }

    logFilesystem(sessionId, operation, target, success, error) {
        if (!this.logger || typeof this.logger.logFilesystem !== 'function') {
            return;
        }
        this.logger.logFilesystem(sessionId, operation, target, success, error);
    }

    tokenize(command) {
        const tokens = [];
        let current = '';
        let quote = null;
        let escaped = false;
        for (const ch of String(command)) {
            if (escaped) {
                current += ch;
                escaped = false;
                continue;
            }
            if (ch === '\\' && quote !== '\'') {
                escaped = true;
                continue;
            }
            if (quote) {
                if (ch === quote) quote = null;
                else current += ch;
                continue;
            }
            if (ch === '\'' || ch === '"') {
                quote = ch;
                continue;
            }
            if (/\s/.test(ch)) {
                if (current) {
                    tokens.push(current);
                    current = '';
                }
                continue;
            }
            current += ch;
        }
        if (current) tokens.push(current);
        return tokens;
    }

    splitCommandLine(commandLine) {
        const segments = [];
        let current = '';
        let quote = null;
        const str = String(commandLine);
        for (let i = 0; i < str.length; i += 1) {
            const ch = str[i];
            if (quote) {
                current += ch;
                if (ch === quote) quote = null;
                continue;
            }
            if (ch === '\'' || ch === '"') {
                quote = ch;
                current += ch;
                continue;
            }
            if (ch === '&' && str[i + 1] === '&') {
                if (current.trim()) segments.push({ cmd: current.trim(), joiner: '&&' });
                current = '';
                i += 1;
                continue;
            }
            if (ch === '|' && str[i + 1] === '|') {
                if (current.trim()) segments.push({ cmd: current.trim(), joiner: '||' });
                current = '';
                i += 1;
                continue;
            }
            if (ch === '|') {
                if (current.trim()) segments.push({ cmd: current.trim(), joiner: '|' });
                current = '';
                continue;
            }
            if (ch === ';') {
                if (current.trim()) segments.push({ cmd: current.trim(), joiner: ';' });
                current = '';
                continue;
            }
            current += ch;
        }
        if (current.trim()) segments.push({ cmd: current.trim(), joiner: null });
        return segments.length ? segments : [{ cmd: commandLine, joiner: null }];
    }

    async executeSingleWithStdin(sessionId, cmdText, stdin) {
        const tokens = this.expandAlias(this.tokenize(cmdText));
        if (tokens.length === 0) {
            return { output: '', source: 'pipe', aiGenerated: false, exitCode: 0 };
        }
        const cmd = tokens[0];
        const args = tokens.slice(1);
        const lines = String(stdin).split('\n');

        switch (cmd) {
            case 'grep': {
                const { flags, values } = this.parseOptions(args);
                if (!values.length) {
                    return { output: 'grep: usage: grep PATTERN', source: 'filesystem', aiGenerated: false, exitCode: 2 };
                }
                let regex;
                try {
                    regex = new RegExp(values[0], flags.has('i') ? 'i' : '');
                } catch {
                    return { output: `grep: invalid regular expression: ${values[0]}`, source: 'filesystem', aiGenerated: false, exitCode: 2 };
                }
                const matched = lines.filter((line) => regex.test(line));
                return { output: matched.join('\n'), source: 'filesystem', aiGenerated: false, exitCode: matched.length ? 0 : 1 };
            }
            case 'head': {
                let count = 10;
                const nIdx = args.indexOf('-n');
                if (nIdx >= 0 && args[nIdx + 1]) {
                    const p = Number(args[nIdx + 1]);
                    if (Number.isFinite(p) && p > 0) count = Math.floor(p);
                }
                return { output: lines.slice(0, count).join('\n'), source: 'filesystem', aiGenerated: false, exitCode: 0 };
            }
            case 'tail': {
                let count = 10;
                const nIdx = args.indexOf('-n');
                if (nIdx >= 0 && args[nIdx + 1]) {
                    const p = Number(args[nIdx + 1]);
                    if (Number.isFinite(p) && p > 0) count = Math.floor(p);
                }
                return { output: lines.slice(-count).join('\n'), source: 'filesystem', aiGenerated: false, exitCode: 0 };
            }
            case 'wc': {
                const content = stdin;
                const wLines = content.length ? content.split('\n').length - 1 : 0;
                const words = content.trim() ? content.trim().split(/\s+/).length : 0;
                const bytes = Buffer.byteLength(content, 'utf8');
                return { output: `${String(wLines).padStart(7, ' ')} ${String(words).padStart(7, ' ')} ${String(bytes).padStart(7, ' ')}`, source: 'filesystem', aiGenerated: false, exitCode: 0 };
            }
            case 'sort': {
                const { flags } = this.parseOptions(args);
                const sorted = [...lines].sort((a, b) => (flags.has('r') ? b.localeCompare(a) : a.localeCompare(b)));
                return { output: sorted.join('\n'), source: 'filesystem', aiGenerated: false, exitCode: 0 };
            }
            case 'uniq': {
                const deduped = lines.filter((line, idx) => idx === 0 || line !== lines[idx - 1]);
                return { output: deduped.join('\n'), source: 'filesystem', aiGenerated: false, exitCode: 0 };
            }
            case 'awk':
            case 'sed': {
                if (this.ai.isEnabled()) {
                    const context = { ...this.fs.getSessionContext(sessionId), hostname: this.hostname };
                    const aiOutput = await this.ai.generateResponse(sessionId, cmdText, context);
                    if (aiOutput !== null) {
                        return { output: aiOutput, source: 'ai', aiGenerated: true, exitCode: 0 };
                    }
                }
                return { output: stdin, source: 'pipe', aiGenerated: false, exitCode: 0 };
            }
            default:
                return this.executeSingle(sessionId, cmdText);
        }
    }

    recordHistory(sessionId, command) {
        if (!this.commandHistory.has(sessionId)) this.commandHistory.set(sessionId, []);
        const history = this.commandHistory.get(sessionId);
        history.push(command);
        if (history.length > 200) history.shift();
    }

    renderHistory(sessionId) {
        return (this.commandHistory.get(sessionId) || [])
            .slice(-50)
            .map((command, index) => `${String(index + 1).padStart(5, ' ')}  ${command}`)
            .join('\n');
    }

    mockUptime() {
        const seconds = Math.floor((Date.now() - this.startedAt) / 1000);
        const days = Math.floor(seconds / 86400);
        const hours = Math.floor((seconds % 86400) / 3600);
        const mins = Math.floor((seconds % 3600) / 60);
        return ` ${new Date().toTimeString().slice(0, 8)} up ${days} days, ${String(hours).padStart(2, '0')}:${String(mins).padStart(2, '0')},  2 users,  load average: 0.05, 0.09, 0.12`;
    }

    mockPs(args = []) {
        if (args.includes('aux') || (args.includes('-e') && args.includes('-f'))) {
            return [
                'USER       PID %CPU %MEM    VSZ   RSS TTY      STAT START   TIME COMMAND',
                'root         1  0.0  0.2 168944 11880 ?        Ss   Feb10   0:03 /sbin/init',
                'root       324  0.0  0.1  13128  4620 ?        Ss   Feb10   0:00 /usr/sbin/sshd -D',
                'root      1123  0.3  1.1 312044 24120 ?        Ssl  Feb10   3:12 /usr/bin/dockerd -H fd://',
                'mysql     1188  0.5  3.2 1904020 248300 ?      Ssl  Feb10   6:47 /usr/sbin/mysqld',
                'root      2247  0.0  0.1  14832  6080 pts/0    Ss   18:36   0:00 -bash',
                'root      2311  0.0  0.0  12004  3488 pts/0    R+   18:42   0:00 ps aux'
            ].join('\n');
        }
        return '  PID TTY          TIME CMD\n    1 ?        00:00:02 systemd\n  324 ?        00:00:00 sshd\n  456 pts/0    00:00:00 bash\n  789 pts/0    00:00:00 ps';
    }

    mockNetstat() {
        return 'Active Internet connections (servers and established)\nProto Recv-Q Send-Q Local Address           Foreign Address         State\ntcp        0      0 0.0.0.0:22              0.0.0.0:*               LISTEN\ntcp        0      0 0.0.0.0:80              0.0.0.0:*               LISTEN\ntcp        0      0 127.0.0.1:3306          0.0.0.0:*               LISTEN';
    }

    mockNetwork() {
        return 'eth0: flags=4163<UP,BROADCAST,RUNNING,MULTICAST>  mtu 1500\n        inet 192.168.56.23  netmask 255.255.255.0  broadcast 192.168.56.255\n        inet6 fe80::216:3eff:feaa:bbcc  prefixlen 64  scopeid 0x20<link>\n        ether 00:16:3e:aa:bb:cc  txqueuelen 1000  (Ethernet)';
    }

    mockDf() {
        return 'Filesystem      Size  Used Avail Use% Mounted on\n/dev/sda1        60G   23G   34G  41% /\ntmpfs           2.0G  1.2M  2.0G   1% /run\n/dev/sda2       120G   48G   66G  43% /home';
    }

    mockFree() {
        return '              total        used        free      shared  buff/cache   available\nMem:        8048576     2167424     3184128      128000     2697024     5489232\nSwap:       2097152      163840     1933312';
    }

    mockDocker(args) {
        const sub = args[0] || '';
        if (sub === 'images' || (sub === 'image' && args[1] === 'ls')) {
            return [
                'REPOSITORY          TAG       IMAGE ID       CREATED         SIZE',
                'ubuntu              latest    8a3cdc4d1ad3   2 weeks ago     78.1MB',
                'nginx               latest    605c77e624dd   3 weeks ago     187MB',
                'redis               latest    7b0333f2f1d9   4 weeks ago     137MB',
                'mysql               5.7       5107333e08a8   2 months ago    448MB',
                'hello-world         latest    feb5d9fea6a5   6 months ago    13.3kB'
            ].join('\n');
        }

        if (sub === 'ps' || (sub === 'container' && args[1] === 'ls')) {
            const all = args.includes('-a') || args.includes('--all');
            if (all) {
                return [
                    'CONTAINER ID   IMAGE          COMMAND                  CREATED         STATUS                      PORTS                    NAMES',
                    'a31b9d0f1c2d   nginx:latest   "/docker-entrypoint.…"   2 days ago      Up 2 days                   0.0.0.0:80->80/tcp       web-nginx',
                    '5f17cbf8bcaa   redis:latest   "docker-entrypoint.s…"   3 days ago      Exited (0) 12 hours ago                              redis-cache',
                    'cf0f0e9ab17d   mysql:5.7      "docker-entrypoint.s…"   5 days ago      Up 5 days                   0.0.0.0:3306->3306/tcp   mysql57'
                ].join('\n');
            }
            return [
                'CONTAINER ID   IMAGE          COMMAND                  CREATED         STATUS         PORTS                    NAMES',
                'a31b9d0f1c2d   nginx:latest   "/docker-entrypoint.…"   2 days ago      Up 2 days      0.0.0.0:80->80/tcp       web-nginx',
                'cf0f0e9ab17d   mysql:5.7      "docker-entrypoint.s…"   5 days ago      Up 5 days      0.0.0.0:3306->3306/tcp   mysql57'
            ].join('\n');
        }

        if (sub === 'version') {
            return [
                'Client:',
                ' Version:           24.0.6',
                ' API version:       1.43',
                ' Go version:        go1.20.7',
                ' Git commit:        ed223bc',
                '',
                'Server:',
                ' Engine:',
                '  Version:          24.0.6',
                '  API version:      1.43 (minimum version 1.12)',
                '  Go version:       go1.20.7',
                '  Git commit:       1a79695'
            ].join('\n');
        }

        if (sub === 'info') {
            return [
                'Client:',
                ' Context:    default',
                ' Debug Mode: false',
                '',
                'Server:',
                ' Containers: 3',
                '  Running: 2',
                '  Paused: 0',
                '  Stopped: 1',
                ' Images: 12',
                ' Server Version: 24.0.6',
                ' Storage Driver: overlay2',
                ' Cgroup Driver: cgroupfs',
                ' Logging Driver: json-file',
                ' Kernel Version: 5.15.0-91-generic',
                ' Operating System: Ubuntu 22.04.4 LTS',
                ' CPUs: 4',
                ' Total Memory: 7.68GiB'
            ].join('\n');
        }

        return 'docker: "help" for more information.\nUsage: docker [OPTIONS] COMMAND';
    }

    resolveWhich(args) {
        const known = new Map([
            ['bash', '/bin/bash'], ['sh', '/bin/sh'], ['ls', '/bin/ls'],
            ['cat', '/bin/cat'], ['grep', '/bin/grep'], ['awk', '/usr/bin/awk'],
            ['sed', '/bin/sed'], ['python3', '/usr/bin/python3'], ['python', '/usr/bin/python'],
            ['node', '/usr/bin/node'], ['npm', '/usr/bin/npm'], ['git', '/usr/bin/git'],
            ['curl', '/usr/bin/curl'], ['wget', '/usr/bin/wget'],
            ['docker', '/usr/bin/docker'], ['docker-compose', '/usr/local/bin/docker-compose'],
            ['kubectl', '/usr/bin/kubectl'], ['systemctl', '/bin/systemctl'],
            ['journalctl', '/bin/journalctl'], ['service', '/usr/sbin/service'],
            ['ps', '/bin/ps'], ['netstat', '/bin/netstat'], ['ss', '/bin/ss'],
            ['ip', '/sbin/ip'], ['ifconfig', '/sbin/ifconfig'],
            ['find', '/usr/bin/find'], ['tail', '/usr/bin/tail'], ['head', '/usr/bin/head'],
            ['wc', '/usr/bin/wc'], ['sort', '/usr/bin/sort'], ['uniq', '/usr/bin/uniq'],
            ['ping', '/bin/ping'], ['nslookup', '/usr/bin/nslookup'], ['dig', '/usr/bin/dig'],
            ['traceroute', '/usr/bin/traceroute'], ['tracepath', '/usr/bin/tracepath'],
            ['nmap', '/usr/bin/nmap'], ['nc', '/bin/nc'], ['netcat', '/bin/netcat'],
            ['ssh', '/usr/bin/ssh'], ['scp', '/usr/bin/scp'], ['rsync', '/usr/bin/rsync'],
            ['ssh-keygen', '/usr/bin/ssh-keygen'],
            ['top', '/usr/bin/top'], ['lsof', '/usr/bin/lsof'], ['df', '/bin/df'],
            ['free', '/usr/bin/free'], ['uname', '/bin/uname'], ['uptime', '/usr/bin/uptime'],
            ['date', '/bin/date'], ['env', '/usr/bin/env'], ['which', '/usr/bin/which'],
            ['hostname', '/bin/hostname'], ['whoami', '/usr/bin/whoami'], ['id', '/usr/bin/id'],
            ['su', '/bin/su'], ['sudo', '/usr/bin/sudo'], ['passwd', '/usr/bin/passwd'],
            ['useradd', '/usr/sbin/useradd'], ['usermod', '/usr/sbin/usermod'],
            ['chmod', '/bin/chmod'], ['chown', '/bin/chown'], ['touch', '/bin/touch'],
            ['mkdir', '/bin/mkdir'], ['rm', '/bin/rm'], ['cp', '/bin/cp'], ['mv', '/bin/mv'],
            ['pwd', '/bin/pwd'], ['echo', '/bin/echo'], ['printf', '/usr/bin/printf'],
            ['nohup', '/usr/bin/nohup'], ['at', '/usr/bin/at'],
            ['iptables', '/sbin/iptables'], ['ufw', '/usr/sbin/ufw'],
            ['lsblk', '/bin/lsblk'], ['lscpu', '/usr/bin/lscpu'], ['dmesg', '/bin/dmesg'],
            ['mount', '/bin/mount'], ['route', '/sbin/route'],
            ['who', '/usr/bin/who'], ['w', '/usr/bin/w'], ['last', '/usr/bin/last'],
        ]);
        if (!args.length) {
            return 'which: no command in ($PATH)';
        }
        const results = [];
        for (const cmd of args) {
            if (cmd === 'll') {
                results.push('ll: aliased to ls -la');
                continue;
            }
            if (known.has(cmd)) {
                results.push(known.get(cmd));
            } else {
                results.push(`which: no ${cmd} in (/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin)`);
            }
        }
        return results.join('\n');
    }

    mockWho() {
        const d = new Date();
        const pad = (n) => String(n).padStart(2, '0');
        const dateStr = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
        const timeStr = `${pad(d.getHours())}:${pad(d.getMinutes())}`;
        return `root     pts/0        ${dateStr} ${timeStr} (10.0.0.5)`;
    }

    mockW() {
        const d = new Date();
        const pad = (n) => String(n).padStart(2, '0');
        const timeStr = `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
        const loginMins = Math.max(0, d.getMinutes() - 5);
        const loginTime = `${pad(d.getHours())}:${pad(loginMins)}`;
        return [
            ` ${timeStr} up 3 days,  7:41,  1 user,  load average: 0.03, 0.05, 0.08`,
            'USER     TTY      FROM             LOGIN@   IDLE   JCPU   PCPU WHAT',
            `root     pts/0    10.0.0.5         ${loginTime}    0.00s  0.04s  0.01s -bash`
        ].join('\n');
    }

    mockLast() {
        const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
        const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
        const fmtEntry = (dt) => `${DAYS[dt.getDay()]} ${MONTHS[dt.getMonth()]} ${String(dt.getDate()).padStart(2, ' ')}`;
        const now = new Date();
        const yesterday = new Date(now - 86400000);
        const weekAgo = new Date(now - 6 * 86400000);
        return [
            `root     pts/0        10.0.0.5         ${fmtEntry(now)} 15:42   still logged in`,
            `admin    pts/1        185.220.101.3    ${fmtEntry(yesterday)} 14:21 - 14:22  (00:01)`,
            `reboot   system boot  5.15.0-91-gene   ${fmtEntry(yesterday)} 12:01   still running`,
            '',
            `wtmp begins ${fmtEntry(weekAgo)} 10:11:03 ${weekAgo.getFullYear()}`
        ].join('\n');
    }

    mockLsbRelease(args) {
        if (args.includes('-a')) {
            return [
                'Distributor ID:\tUbuntu',
                'Description:\tUbuntu 22.04.4 LTS',
                'Release:\t22.04',
                'Codename:\tjammy'
            ].join('\n');
        }
        return 'Ubuntu';
    }

    mockLsblk() {
        return [
            'NAME   MAJ:MIN RM   SIZE RO TYPE MOUNTPOINTS',
            'sda      8:0    0   120G  0 disk',
            '├─sda1   8:1    0    60G  0 part /',
            '├─sda2   8:2    0    58G  0 part /home',
            '└─sda3   8:3    0     2G  0 part [SWAP]'
        ].join('\n');
    }

    mockLscpu() {
        return [
            'Architecture:                    x86_64',
            'CPU op-mode(s):                  32-bit, 64-bit',
            'Byte Order:                      Little Endian',
            'Address sizes:                   52 bits physical, 57 bits virtual',
            'CPU(s):                          256',
            'On-line CPU(s) list:             0-255',
            'Vendor ID:                       GenuineIntel',
            'Model name:                      Intel(R) Xeon(R) Platinum 8592+',
            'CPU family:                      6',
            'Model:                           207',
            'Thread(s) per core:              2',
            'Core(s) per socket:              64',
            'Socket(s):                       2',
            'Stepping:                        2',
            'CPU max MHz:                     3900.0000',
            'CPU min MHz:                     800.0000',
            'BogoMIPS:                        7800.00',
            'Virtualization:                  VT-x',
            'L1d cache:                       6 MiB (128 instances)',
            'L1i cache:                       8 MiB (128 instances)',
            'L2 cache:                        256 MiB (128 instances)',
            'L3 cache:                        640 MiB (2 instances)',
            'NUMA node(s):                    2',
            'NUMA node0 CPU(s):               0-63,128-191',
            'NUMA node1 CPU(s):               64-127,192-255',
            'Flags:                           fpu vme de pse tsc msr pae mce cx8 apic sep mtrr pge mca cmov',
            '                                 pat pse36 clflush mmx fxsr sse sse2 ss ht syscall nx pdpe1gb',
            '                                 rdtscp lm constant_tsc arch_perfmon rep_good nopl xtopology cpuid',
            '                                 tsc_known_freq pni pclmulqdq vmx ssse3 fma cx16 pcid sse4_1 sse4_2',
            '                                 x2apic movbe popcnt aes xsave avx f16c rdrand lahf_lm avx2 bmi1 bmi2',
            '                                 invpcid rdseed adx smap clflushopt clwb intel_pt sha_ni avx512f avx512dq',
            '                                 avx512cd avx512bw avx512vl avx_vnni gfni vaes vpclmulqdq avx512_vnni'
        ].join('\n');
    }

    mockRoute() {
        return [
            'Kernel IP routing table',
            'Destination     Gateway         Genmask         Flags Metric Ref    Use Iface',
            '0.0.0.0         192.168.56.1    0.0.0.0         UG    100    0        0 eth0',
            '192.168.56.0    0.0.0.0         255.255.255.0   U     100    0        0 eth0'
        ].join('\n');
    }

    mockCrontab(args, username) {
        if (args.includes('-l') || args.length === 0) {
            return [
                '# m h  dom mon dow   command',
                '*/5 * * * * /usr/local/bin/agent --sync',
                '0 2 * * * /usr/local/bin/backup.sh'
            ].join('\n');
        }
        if (args.includes('-r')) {
            return `crontab: removing crontab for ${username}`;
        }
        return 'crontab: invalid option';
    }

    mockJournalctl(args) {
        const unitIndex = args.indexOf('-u');
        const unit = unitIndex >= 0 && args[unitIndex + 1] ? args[unitIndex + 1] : 'sshd';
        const d = new Date();
        const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
        const datePrefix = `${MONTHS[d.getMonth()]} ${String(d.getDate()).padStart(2, ' ')}`;
        return [
            `${datePrefix} 15:01:14 honeypot systemd[1]: Started ${unit}.`,
            `${datePrefix} 15:03:50 honeypot ${unit}[415]: Accepted password for root from 10.0.0.5 port 54012 ssh2`,
            `${datePrefix} 15:09:22 honeypot ${unit}[792]: Connection closed by authenticating user root 10.0.0.5 port 54012 [preauth]`
        ].join('\n');
    }

    mockService(args) {
        const svc = args[0] || 'ssh';
        const action = args[1] || 'status';
        if (action === 'status') {
            return `${svc} is running`;
        }
        if (action === 'restart') {
            return `Restarting ${svc}: ${svc}.`;
        }
        if (action === 'start') {
            return `Starting ${svc}: ${svc}.`;
        }
        if (action === 'stop') {
            return `Stopping ${svc}: ${svc}.`;
        }
        return `${svc}: unrecognized service`;
    }

    mockSystemctl(args) {
        if (args.includes('list-units')) {
            return [
                '  UNIT                    LOAD   ACTIVE SUB     DESCRIPTION',
                '  cron.service            loaded active running Regular background program processing daemon',
                '  dbus.service            loaded active running D-Bus System Message Bus',
                '  docker.service          loaded active running Docker Application Container Engine',
                '  mysql.service           loaded active running MySQL Community Server',
                '  nginx.service           loaded active running A high performance web server',
                '  rsyslog.service         loaded active running System Logging Service',
                '  ssh.service             loaded active running OpenBSD Secure Shell server',
                '',
                'LOAD   = Reflects whether the unit definition was properly loaded.',
                'ACTIVE = The high-level unit activation state.',
                'SUB    = The low-level unit activation state.'
            ].join('\n');
        }
        if (args.includes('list-timers')) {
            const td = new Date();
            const tdTomorrow = new Date(td);
            tdTomorrow.setDate(tdTomorrow.getDate() + 1);
            const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
            const tdPad = (n) => String(n).padStart(2, '0');
            const fmtDt = (dt) => `${DAYS[dt.getDay()]} ${dt.getUTCFullYear()}-${tdPad(dt.getUTCMonth() + 1)}-${tdPad(dt.getUTCDate())}`;
            return [
                'NEXT                        LEFT          LAST                        PASSED       UNIT                         ACTIVATES',
                `${fmtDt(tdTomorrow)} 00:00:00 UTC 5h 17min left ${fmtDt(td)} 00:00:01 UTC 18h ago      apt-daily.timer              apt-daily.service`,
                `${fmtDt(tdTomorrow)} 06:15:00 UTC 11h left      ${fmtDt(td)} 06:15:00 UTC 12h ago      logrotate.timer              logrotate.service`,
                `n/a                         n/a           ${fmtDt(td)} 12:00:00 UTC 6h ago       fstrim.timer                 fstrim.service`
            ].join('\n');
        }
        if (args[0] === 'status') {
            const sd = new Date();
            const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
            const sdPad = (n) => String(n).padStart(2, '0');
            const bootDate = `${DAYS[sd.getDay()]} ${sd.getUTCFullYear()}-${sdPad(sd.getUTCMonth() + 1)}-${sdPad(sd.getUTCDate())} 12:01:12 UTC`;
            const svc = args[1] || 'ssh';
            return [
                `● ${svc}.service - ${svc === 'ssh' ? 'OpenBSD Secure Shell server' : `${svc} service`}`,
                '     Loaded: loaded (/lib/systemd/system/ssh.service; enabled; vendor preset: enabled)',
                `     Active: active (running) since ${bootDate}; 6h ago`,
                '   Main PID: 324 (sshd)',
                '      Tasks: 1 (limit: 9388)',
                '     Memory: 8.7M'
            ].join('\n');
        }
        if (args[0] === 'enable') {
            const svc = args[1] || 'ssh';
            return `Synchronizing state of ${svc}.service with SysV service script.\nCreated symlink /etc/systemd/system/multi-user.target.wants/${svc}.service -> /lib/systemd/system/${svc}.service.`;
        }
        if (args[0] === 'disable') {
            const svc = args[1] || 'ssh';
            return `Removed /etc/systemd/system/multi-user.target.wants/${svc}.service.`;
        }
        if (args[0] === 'restart' || args[0] === 'start' || args[0] === 'stop') {
            const svc = args[1] || 'ssh';
            const action = args[0] === 'stop' ? 'stopped' : `${args[0]}ed`;
            return `${action} ${svc}.service`;
        }
        return 'systemctl [OPTIONS...] COMMAND ...';
    }

    mockHostnamectl() {
        return [
            ' Static hostname: honeypot',
            '       Icon name: computer-vm',
            '         Chassis: vm',
            '      Machine ID: 1f7c7a4f5d4342d4a9d8d4ccf0286abc',
            '         Boot ID: 8bf1f6e4f39f45d7a296fb2b0e6e5c42',
            '  Virtualization: kvm',
            'Operating System: Ubuntu 22.04.4 LTS',
            '          Kernel: Linux 5.15.0-91-generic',
            '    Architecture: x86-64'
        ].join('\n');
    }

    mockTimedatectl() {
        const d = new Date();
        const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
        const pad = (n) => String(n).padStart(2, '0');
        const timeStr = `${DAYS[d.getUTCDay()]} ${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())} ${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}:${pad(d.getUTCSeconds())} UTC`;
        return [
            `               Local time: ${timeStr}`,
            `           Universal time: ${timeStr}`,
            `                 RTC time: ${timeStr.replace(' UTC', '')}`,
            '                Time zone: UTC (UTC, +0000)',
            'System clock synchronized: yes',
            '              NTP service: active',
            '          RTC in local TZ: no'
        ].join('\n');
    }

    mockTop() {
        return [
            'top - 18:42:11 up 3 days, 10:14,  1 user,  load average: 0.08, 0.06, 0.05',
            'Tasks: 132 total,   1 running, 131 sleeping,   0 stopped,   0 zombie',
            '%Cpu(s):  1.2 us,  0.6 sy,  0.0 ni, 98.0 id,  0.1 wa,  0.0 hi,  0.1 si,  0.0 st',
            'MiB Mem :   7680.0 total,   2910.0 free,   2130.0 used,   2640.0 buff/cache',
            'MiB Swap:   2048.0 total,   1920.0 free,    128.0 used.   5100.0 avail Mem',
            '',
            '  PID USER      PR  NI    VIRT    RES    SHR S  %CPU %MEM     TIME+ COMMAND',
            ' 1123 root      20   0  312044  24120  11872 S   1.3  0.3   3:12.23 dockerd',
            ' 1250 root      20   0  151200  10460   7420 S   0.7  0.1   1:02.87 sshd',
            ' 1321 root      20   0   14832   6120   4500 R   0.7  0.1   0:00.03 top'
        ].join('\n');
    }

    mockMount() {
        return [
            '/dev/sda1 on / type ext4 (rw,relatime,errors=remount-ro)',
            'proc on /proc type proc (rw,nosuid,nodev,noexec,relatime)',
            'sysfs on /sys type sysfs (rw,nosuid,nodev,noexec,relatime)',
            'tmpfs on /run type tmpfs (rw,nosuid,nodev,mode=755)',
            '/dev/sda2 on /home type ext4 (rw,relatime)',
            'overlay on /var/lib/docker/overlay2 type overlay (rw,relatime)'
        ].join('\n');
    }

    mockDmesg() {
        return [
            '[    0.000000] Linux version 5.15.0-91-generic (buildd@lcy02-amd64-091)',
            '[    0.101412] ACPI: Added _OSI(Module Device)',
            '[    0.204992] PCI: Using host bridge windows from ACPI; if necessary, use "pci=nocrs" and report a bug',
            '[    1.113456] EXT4-fs (sda1): mounted filesystem with ordered data mode. Opts: (null)',
            '[    2.290154] systemd[1]: Started OpenBSD Secure Shell server.'
        ].join('\n');
    }

    mockIptables(args) {
        if (args.includes('-S')) {
            return [
                '-P INPUT ACCEPT',
                '-P FORWARD DROP',
                '-P OUTPUT ACCEPT',
                '-A INPUT -m conntrack --ctstate RELATED,ESTABLISHED -j ACCEPT',
                '-A INPUT -p tcp -m tcp --dport 22 -j ACCEPT',
                '-A INPUT -i lo -j ACCEPT'
            ].join('\n');
        }
        return [
            'Chain INPUT (policy ACCEPT)',
            'target     prot opt source               destination',
            'ACCEPT     all  --  anywhere             anywhere             ctstate RELATED,ESTABLISHED',
            'ACCEPT     tcp  --  anywhere             anywhere             tcp dpt:ssh',
            'ACCEPT     all  --  localhost            anywhere',
            '',
            'Chain FORWARD (policy DROP)',
            'target     prot opt source               destination',
            '',
            'Chain OUTPUT (policy ACCEPT)',
            'target     prot opt source               destination'
        ].join('\n');
    }

    mockUfw(args) {
        if (args.includes('status')) {
            return [
                'Status: active',
                '',
                'To                         Action      From',
                '--                         ------      ----',
                '22/tcp                     ALLOW       Anywhere',
                '80/tcp                     ALLOW       Anywhere',
                '443/tcp                    ALLOW       Anywhere',
                '22/tcp (v6)                ALLOW       Anywhere (v6)'
            ].join('\n');
        }
        return 'Command may disrupt existing ssh connections. Proceed with operation (y|n)?';
    }

    mockPing(args) {
        const host = args.find((a) => !a.startsWith('-')) || '8.8.8.8';
        return [
            `PING ${host} (${host}) 56(84) bytes of data.`,
            `64 bytes from ${host}: icmp_seq=1 ttl=56 time=24.3 ms`,
            `64 bytes from ${host}: icmp_seq=2 ttl=56 time=23.9 ms`,
            `64 bytes from ${host}: icmp_seq=3 ttl=56 time=24.1 ms`,
            '',
            `--- ${host} ping statistics ---`,
            '3 packets transmitted, 3 received, 0% packet loss, time 2002ms',
            'rtt min/avg/max/mdev = 23.905/24.121/24.337/0.176 ms'
        ].join('\n');
    }

    mockNslookup(args) {
        const target = args.find((a) => !a.startsWith('-')) || 'example.com';
        return [
            'Server:\t\t8.8.8.8',
            'Address:\t8.8.8.8#53',
            '',
            'Non-authoritative answer:',
            `Name:\t${target}`,
            'Address: 93.184.216.34'
        ].join('\n');
    }

    mockDig(args) {
        const target = args.find((a) => !a.startsWith('-') && a !== '@') || 'example.com';
        return [
            '; <<>> DiG 9.18.24 <<>> example.com',
            ';; global options: +cmd',
            ';; Got answer:',
            ';; ->>HEADER<<- opcode: QUERY, status: NOERROR, id: 41732',
            ';; QUESTION SECTION:',
            `;${target}.\t\tIN\tA`,
            '',
            ';; ANSWER SECTION:',
            `${target}.\t299\tIN\tA\t93.184.216.34`,
            '',
            ';; Query time: 14 msec',
            ';; SERVER: 8.8.8.8#53(8.8.8.8)'
        ].join('\n');
    }

    mockTraceroute(args) {
        const target = args.find((a) => !a.startsWith('-')) || '8.8.8.8';
        return [
            `traceroute to ${target} (${target}), 30 hops max, 60 byte packets`,
            ' 1  192.168.56.1  0.530 ms  0.481 ms  0.454 ms',
            ' 2  10.10.0.1     3.114 ms  3.042 ms  2.995 ms',
            ' 3  172.16.0.9    7.812 ms  7.766 ms  7.690 ms',
            ` 4  ${target}      21.445 ms 21.372 ms 21.301 ms`
        ].join('\n');
    }

    mockKubectl(args) {
        if (args.includes('version')) {
            return [
                'Client Version: v1.29.2',
                'Kustomize Version: v5.0.4',
                'Server Version: v1.28.6'
            ].join('\n');
        }
        if (args.includes('get') && args.includes('pods')) {
            return [
                'NAME                                   READY   STATUS    RESTARTS   AGE',
                'api-server-5d6779b5db-v2rjx           1/1     Running   0          2d13h',
                'worker-processor-76f66b8f8f-l9hfg     1/1     Running   1          2d13h'
            ].join('\n');
        }
        return 'kubectl controls the Kubernetes cluster manager.';
    }

    mockLsof(args) {
        if (args.includes('-i')) {
            return [
                'COMMAND   PID USER   FD   TYPE DEVICE SIZE/OFF NODE NAME',
                'sshd      324 root    3u  IPv4  21322      0t0  TCP *:22 (LISTEN)',
                'nginx    1032 root    6u  IPv4  28113      0t0  TCP *:80 (LISTEN)',
                'mysqld   1188 mysql  21u  IPv4  30082      0t0  TCP 127.0.0.1:3306 (LISTEN)',
                'dockerd  1123 root   13u  IPv4  45671      0t0  TCP *:2375 (LISTEN)'
            ].join('\n');
        }
        return [
            'COMMAND   PID USER   FD      TYPE             DEVICE SIZE/OFF    NODE NAME',
            'bash     2247 root  cwd       DIR                8,2     4096 1048577 /root',
            'bash     2247 root  txt       REG                8,1  1265648  527903 /usr/bin/bash',
            'sshd      324 root  txt       REG                8,1   907784  529011 /usr/sbin/sshd'
        ].join('\n');
    }

    mockSshKeygen(args, username) {
        const keyTypeIndex = args.indexOf('-t');
        const keyType = keyTypeIndex >= 0 && args[keyTypeIndex + 1] ? args[keyTypeIndex + 1] : 'rsa';
        const fileIndex = args.indexOf('-f');
        const filePath = fileIndex >= 0 && args[fileIndex + 1] ? args[fileIndex + 1] : `/home/${username}/.ssh/id_${keyType}`;
        return [
            `Generating public/private ${keyType} key pair.`,
            `Your identification has been saved in ${filePath}`,
            `Your public key has been saved in ${filePath}.pub`,
            'The key fingerprint is:',
            `SHA256:${this.fakeFingerprint()} ${username}@honeypot`,
            'The key\'s randomart image is:',
            '+---[RSA 3072]----+',
            '|   .o=+o..       |',
            '|  . o=+o..       |',
            '| .   .*oo .      |',
            '|  .  .+o o .     |',
            '|   o . S. o      |',
            '|  . + * + .      |',
            '|   + = O .       |',
            '|    E B =        |',
            '|     . +.        |',
            '+----[SHA256]-----+'
        ].join('\n');
    }

    fakeFingerprint() {
        return 'w6Qxq+QqXWR5cQn9r8LJ2eN2gASt5yQ1iXK3v5R9n0E';
    }

    mockScp(args) {
        const target = args[args.length - 1] || 'remote:/tmp/file';
        return [
            `ssh: connect to host ${target.split(':')[0] || 'remote'} port 22: Connection timed out`,
            'scp: Connection closed'
        ].join('\n');
    }

    mockRsync(args) {
        const target = args[args.length - 1] || 'remote:/tmp/';
        return [
            `ssh: connect to host ${target.split(':')[0] || 'remote'} port 22: Connection refused`,
            'rsync: connection unexpectedly closed (0 bytes received so far) [sender]',
            'rsync error: unexplained error (code 255) at io.c(232) [sender=3.2.7]'
        ].join('\n');
    }

    mockNetcat(args) {
        if (args.includes('-l') || args.includes('-lvnp')) {
            return 'listening on [any] 4444 ...';
        }
        const host = args.find((a) => !a.startsWith('-')) || '127.0.0.1';
        const port = args.filter((a) => /^\d+$/.test(a)).pop() || '4444';
        return `Ncat: Version 7.94 ( https://nmap.org/ncat )\nNcat: Connected to ${host}:${port}.`;
    }

    mockNmap(args) {
        const host = args.find((a) => !a.startsWith('-')) || '192.168.56.23';
        return [
            `Starting Nmap 7.94 ( https://nmap.org ) at 2026-02-10 18:45 UTC`,
            `Nmap scan report for ${host}`,
            'Host is up (0.011s latency).',
            'Not shown: 996 filtered tcp ports (no-response)',
            'PORT     STATE SERVICE',
            '22/tcp   open  ssh',
            '80/tcp   open  http',
            '443/tcp  open  https',
            '3306/tcp open  mysql',
            '',
            'Nmap done: 1 IP address (1 host up) scanned in 3.72 seconds'
        ].join('\n');
    }

    mockNohup(args) {
        if (args.length === 0) {
            return 'nohup: missing command operand';
        }
        return `nohup: ignoring input and appending output to 'nohup.out'`;
    }

    mockAt(args) {
        if (args.length === 0) {
            return 'syntax error. Last token seen: \nGarbled time';
        }
        return 'warning: commands will be executed using /bin/sh\njob 7 at Wed Feb 11 03:15:00 2026';
    }

    mockAtq() {
        return '7\tWed Feb 11 03:15:00 2026 a root';
    }

    cleanupSession(sessionId) {
        this.commandHistory.delete(sessionId);
    }
}

module.exports = CommandHandler;
