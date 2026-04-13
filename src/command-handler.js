const path = require('path');

const {
    WINDOWS_PROFILE,
    formatWindowsIdentity,
    getDriveMetadata,
    resolveWindowsAccountName
} = require('./windows-profile');

const DAY_NAMES = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

const KNOWN_EXECUTABLES = new Map([
    ['cmd', `${WINDOWS_PROFILE.systemRoot}\\System32\\cmd.exe`],
    ['powershell', `${WINDOWS_PROFILE.systemRoot}\\System32\\WindowsPowerShell\\v1.0\\powershell.exe`],
    ['hostname', `${WINDOWS_PROFILE.systemRoot}\\System32\\hostname.exe`],
    ['whoami', `${WINDOWS_PROFILE.systemRoot}\\System32\\whoami.exe`],
    ['systeminfo', `${WINDOWS_PROFILE.systemRoot}\\System32\\systeminfo.exe`],
    ['tasklist', `${WINDOWS_PROFILE.systemRoot}\\System32\\tasklist.exe`],
    ['ipconfig', `${WINDOWS_PROFILE.systemRoot}\\System32\\ipconfig.exe`],
    ['netstat', `${WINDOWS_PROFILE.systemRoot}\\System32\\netstat.exe`],
    ['ping', `${WINDOWS_PROFILE.systemRoot}\\System32\\PING.EXE`],
    ['tracert', `${WINDOWS_PROFILE.systemRoot}\\System32\\tracert.exe`],
    ['nslookup', `${WINDOWS_PROFILE.systemRoot}\\System32\\nslookup.exe`],
    ['findstr', `${WINDOWS_PROFILE.systemRoot}\\System32\\findstr.exe`],
    ['sort', `${WINDOWS_PROFILE.systemRoot}\\System32\\sort.exe`],
    ['attrib', `${WINDOWS_PROFILE.systemRoot}\\System32\\attrib.exe`],
    ['tree', `${WINDOWS_PROFILE.systemRoot}\\System32\\tree.com`],
    ['reg', `${WINDOWS_PROFILE.systemRoot}\\System32\\reg.exe`],
    ['schtasks', `${WINDOWS_PROFILE.systemRoot}\\System32\\schtasks.exe`],
    ['driverquery', `${WINDOWS_PROFILE.systemRoot}\\System32\\driverquery.exe`],
    ['taskkill', `${WINDOWS_PROFILE.systemRoot}\\System32\\taskkill.exe`],
    ['wevtutil', `${WINDOWS_PROFILE.systemRoot}\\System32\\wevtutil.exe`],
    ['quser', `${WINDOWS_PROFILE.systemRoot}\\System32\\quser.exe`],
    ['fsutil', `${WINDOWS_PROFILE.systemRoot}\\System32\\fsutil.exe`],
    ['icacls', `${WINDOWS_PROFILE.systemRoot}\\System32\\icacls.exe`],
    ['vssadmin', `${WINDOWS_PROFILE.systemRoot}\\System32\\vssadmin.exe`],
    ['certutil', `${WINDOWS_PROFILE.systemRoot}\\System32\\certutil.exe`],
    ['curl', `${WINDOWS_PROFILE.systemRoot}\\System32\\curl.exe`],
    ['ssh', `${WINDOWS_PROFILE.systemRoot}\\System32\\OpenSSH\\ssh.exe`],
    ['scp', `${WINDOWS_PROFILE.systemRoot}\\System32\\OpenSSH\\scp.exe`],
    ['python', 'C:\\Program Files\\Python311\\python.exe'],
    ['python3', 'C:\\Program Files\\Python311\\python.exe'],
    ['node', 'C:\\Program Files\\nodejs\\node.exe'],
    ['npm', 'C:\\Program Files\\nodejs\\npm.cmd'],
    ['git', 'C:\\Program Files\\Git\\cmd\\git.exe'],
    ['wmic', `${WINDOWS_PROFILE.systemRoot}\\System32\\wbem\\wmic.exe`],
    ['sc', `${WINDOWS_PROFILE.systemRoot}\\System32\\sc.exe`],
    ['net', `${WINDOWS_PROFILE.systemRoot}\\System32\\net.exe`],
    ['query', `${WINDOWS_PROFILE.systemRoot}\\System32\\query.exe`],
    ['qwinsta', `${WINDOWS_PROFILE.systemRoot}\\System32\\qwinsta.exe`]
]);

const HELP_TOPICS = new Map([
    ['attrib', 'Displays or changes file attributes.'],
    ['cd', 'Displays the name of or changes the current directory.'],
    ['chdir', 'Displays the name of or changes the current directory.'],
    ['copy', 'Copies one or more files to another location.'],
    ['date', 'Displays or sets the date.'],
    ['del', 'Deletes one or more files.'],
    ['dir', 'Displays a list of files and subdirectories in a directory.'],
    ['echo', 'Displays messages, or turns command echoing on or off.'],
    ['findstr', 'Searches for strings in files.'],
    ['mkdir', 'Creates a directory.'],
    ['move', 'Moves one or more files from one directory to another directory.'],
    ['rd', 'Removes a directory.'],
    ['ren', 'Renames a file or files.'],
    ['rmdir', 'Removes a directory.'],
    ['set', 'Displays, sets, or removes environment variables.'],
    ['taskkill', 'Terminates a running process or application.'],
    ['time', 'Displays or sets the system time.'],
    ['tree', 'Graphically displays the directory structure of a drive or path.'],
    ['type', 'Displays the contents of a text file.'],
    ['ver', 'Displays the Windows version.'],
    ['vol', 'Displays a disk volume label and serial number, if they exist.'],
    ['wevtutil', 'Enables retrieval and management of event logs and publishers.'],
    ['where', 'Displays the location of files that match a search pattern.']
]);

function formatRecognitionError(command) {
    return `'${command}' is not recognized as an internal or external command,\noperable program or batch file.`;
}

function formatShortDate(date = new Date()) {
    const month = String(date.getMonth() + 1).padStart(2, '0');
    const day = String(date.getDate()).padStart(2, '0');
    return `${DAY_NAMES[date.getDay()]} ${month}/${day}/${date.getFullYear()}`;
}

function formatShortTime(date = new Date(), includeSeconds = false) {
    const rawHours = date.getHours();
    const hours12 = rawHours % 12 || 12;
    const minutes = String(date.getMinutes()).padStart(2, '0');
    const seconds = String(date.getSeconds()).padStart(2, '0');
    const suffix = rawHours >= 12 ? 'PM' : 'AM';
    return includeSeconds
        ? `${hours12}:${minutes}:${seconds} ${suffix}`
        : `${hours12}:${minutes} ${suffix}`;
}

function formatDateTime(date = new Date(), includeSeconds = false) {
    const month = date.getMonth() + 1;
    const day = date.getDate();
    return `${month}/${day}/${date.getFullYear()} ${formatShortTime(date, includeSeconds)}`;
}

function escapeRegExp(text) {
    return String(text || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function basenameFromUrl(url) {
    try {
        const parsed = new URL(url);
        const name = parsed.pathname.split('/').filter(Boolean).pop();
        return name || 'download.bin';
    } catch {
        return 'download.bin';
    }
}

function decodePowerShellEncodedCommand(encodedCommand) {
    try {
        return Buffer.from(String(encodedCommand || ''), 'base64').toString('utf16le').replace(/\u0000/g, '').trim();
    } catch {
        return '';
    }
}

function wildcardPatternToRegExp(pattern) {
    return new RegExp(`^${escapeRegExp(String(pattern || '*')).replace(/\\\*/g, '.*').replace(/\\\?/g, '.')}$`, 'i');
}

function splitDelimitedValues(value) {
    if (Array.isArray(value)) {
        return value.flatMap((item) => splitDelimitedValues(item));
    }
    return String(value || '')
        .split(',')
        .map((item) => item.trim())
        .filter(Boolean);
}

class CommandHandler {
    constructor(filesystem, aiService, logger, config = {}) {
        this.fs = filesystem;
        this.ai = aiService;
        this.logger = logger;
        this.hostname = WINDOWS_PROFILE.computerName;
        this.commandHistory = new Map();
        this.sessionEnvironments = new Map();
        this.startedAt = Date.now();
        this.pureAIMode = Boolean(config.ai?.pureMode);
    }

    getSessionEnvironment(sessionId) {
        if (!this.sessionEnvironments.has(sessionId)) {
            this.sessionEnvironments.set(sessionId, {});
        }

        const env = this.sessionEnvironments.get(sessionId);
        const user = this.fs.getCurrentUser(sessionId);
        const userProfile = this.fs.getUserProfile(sessionId);
        const homeDrive = userProfile.slice(0, 2);
        const homePath = userProfile.slice(2) || '\\';
        const dynamicValues = {
            ALLUSERSPROFILE: 'C:\\ProgramData',
            APPDATA: `${userProfile}\\AppData\\Roaming`,
            CD: this.fs.getCurrentDir(sessionId),
            COMSPEC: `${WINDOWS_PROFILE.systemRoot}\\System32\\cmd.exe`,
            COMPUTERNAME: WINDOWS_PROFILE.computerName,
            HOMEDRIVE: homeDrive,
            HOMEPATH: homePath,
            LOCALAPPDATA: `${userProfile}\\AppData\\Local`,
            NUMBER_OF_PROCESSORS: String(WINDOWS_PROFILE.processors),
            OS: 'Windows_NT',
            PATH: `${WINDOWS_PROFILE.systemRoot}\\system32;${WINDOWS_PROFILE.systemRoot};${WINDOWS_PROFILE.systemRoot}\\System32\\Wbem;${WINDOWS_PROFILE.systemRoot}\\System32\\WindowsPowerShell\\v1.0\\`,
            PATHEXT: '.COM;.EXE;.BAT;.CMD;.VBS;.VBE;.JS;.JSE;.WSF;.WSH;.MSC',
            PROCESSOR_ARCHITECTURE: 'AMD64',
            PROGRAMDATA: 'C:\\ProgramData',
            PROGRAMFILES: 'C:\\Program Files',
            'PROGRAMFILES(X86)': 'C:\\Program Files (x86)',
            PROMPT: '$P$G',
            PUBLIC: 'C:\\Users\\Public',
            SYSTEMDRIVE: 'C:',
            SYSTEMROOT: WINDOWS_PROFILE.systemRoot,
            TEMP: `${userProfile}\\AppData\\Local\\Temp`,
            TMP: `${userProfile}\\AppData\\Local\\Temp`,
            USERDOMAIN: WINDOWS_PROFILE.computerName,
            USERNAME: user,
            USERPROFILE: userProfile,
            WINDIR: WINDOWS_PROFILE.systemRoot
        };

        for (const [key, value] of Object.entries(dynamicValues)) {
            env[key] = value;
        }

        if (typeof env.ERRORLEVEL !== 'string') {
            env.ERRORLEVEL = '0';
        }

        return env;
    }

    setErrorLevel(sessionId, exitCode) {
        this.getSessionEnvironment(sessionId).ERRORLEVEL = String(exitCode);
    }

    expandEnvironmentReferences(sessionId, text) {
        const env = this.getSessionEnvironment(sessionId);
        return String(text || '').replace(/%([^%]+)%/g, (match, name) => {
            const lookup = String(name || '').trim().toUpperCase();
            return Object.prototype.hasOwnProperty.call(env, lookup) ? env[lookup] : match;
        });
    }

    shouldExpandEnvironment(commandText) {
        return !/^set\s+[^=\s]+=.*$/i.test(String(commandText || '').trim());
    }

    async handleCommand(sessionId, rawCommand) {
        const commandLine = String(rawCommand || '').trim();
        if (!commandLine) {
            return { command: '', output: '', source: 'empty', aiGenerated: false, exitCode: 0 };
        }

        this.recordHistory(sessionId, commandLine);
        const segments = this.splitCommandLine(commandLine);
        const outputs = [];
        let aiGenerated = false;
        let exitCode = 0;
        let source = 'builtin';
        let pipeBuffer = null;

        for (let index = 0; index < segments.length; index += 1) {
            const { cmd, joiner } = segments[index];
            const previousJoiner = index > 0 ? segments[index - 1].joiner : null;

            if (previousJoiner === '&&' && exitCode !== 0) {
                pipeBuffer = null;
                continue;
            }
            if (previousJoiner === '||' && exitCode === 0) {
                pipeBuffer = null;
                continue;
            }

            const expandedCommand = this.shouldExpandEnvironment(cmd)
                ? this.expandEnvironmentReferences(sessionId, cmd)
                : cmd;

            const result = pipeBuffer !== null
                ? await this.executeSingleWithStdin(sessionId, expandedCommand, pipeBuffer)
                : await this.executeSingle(sessionId, expandedCommand);

            aiGenerated = aiGenerated || result.aiGenerated;
            exitCode = result.exitCode;
            source = result.source;
            this.setErrorLevel(sessionId, exitCode);

            if (joiner === '|') {
                pipeBuffer = result.output || '';
                continue;
            }

            pipeBuffer = null;
            if (result.output) {
                outputs.push(result.output);
            }
        }

        return {
            command: commandLine,
            output: outputs.join('\n'),
            source: aiGenerated ? 'ai' : source,
            aiGenerated,
            exitCode
        };
    }

    async executeSingle(sessionId, commandText, options = {}) {
        const normalized = this.normalizeCommandText(commandText);
        if (!normalized) {
            return { output: '', source: 'empty', aiGenerated: false, exitCode: 0 };
        }

        if (!options.skipRedirection) {
            const redirection = this.extractOutputRedirection(normalized);
            if (redirection) {
                const redirected = await this.executeSingle(sessionId, redirection.command, { skipRedirection: true });
                if (redirected.exitCode !== 0) {
                    return redirected;
                }

                const targetPath = this.expandEnvironmentReferences(sessionId, redirection.target);
                const content = redirected.output ? `${redirected.output}\n` : '';
                const written = this.fs.writeFile(sessionId, targetPath, content, { append: redirection.append });
                if (!written.success) {
                    return { output: written.error, source: 'filesystem', aiGenerated: false, exitCode: 1 };
                }

                return {
                    output: '',
                    source: redirected.source,
                    aiGenerated: redirected.aiGenerated,
                    exitCode: 0
                };
            }
        }

        if (/^rem(\s|$)/i.test(normalized) || normalized.startsWith('::')) {
            return { output: '', source: 'builtin', aiGenerated: false, exitCode: 0 };
        }

        const tokens = this.tokenize(normalized);
        if (tokens.length === 0) {
            return { output: '', source: 'empty', aiGenerated: false, exitCode: 0 };
        }

        const cmdRaw = tokens[0];
        const cmd = cmdRaw.toLowerCase();
        const args = tokens.slice(1);

        if (/^[a-z]:$/i.test(cmdRaw)) {
            const result = this.fs.changeDirectory(sessionId, cmdRaw);
            return {
                output: result.success ? '' : result.error,
                source: 'filesystem',
                aiGenerated: false,
                exitCode: result.success ? 0 : 1
            };
        }

        if (this.pureAIMode && this.ai.isEnabled()) {
            const aiResult = await this.generateAiOutput(sessionId, normalized, 'cmd.exe');
            if (aiResult !== null) {
                return { output: aiResult, source: 'ai', aiGenerated: true, exitCode: 0 };
            }
        }

        const builtin = this.handleBuiltin(sessionId, cmd, args);
        if (builtin) {
            return builtin;
        }

        const filesystem = this.handleFilesystem(sessionId, cmd, args);
        if (filesystem) {
            return filesystem;
        }

        const special = await this.handleSpecial(sessionId, cmd, args, normalized);
        if (special) {
            return special;
        }

        if (this.ai.isEnabled()) {
            const aiResult = await this.generateAiOutput(sessionId, normalized, 'cmd.exe');
            if (aiResult !== null) {
                return { output: aiResult, source: 'ai', aiGenerated: true, exitCode: 0 };
            }
        }

        return {
            output: formatRecognitionError(cmdRaw),
            source: 'not_found',
            aiGenerated: false,
            exitCode: 9009
        };
    }

    async executeSingleWithStdin(sessionId, commandText, stdin) {
        const normalized = this.normalizeCommandText(commandText);
        const tokens = this.tokenize(normalized);
        if (tokens.length === 0) {
            return { output: '', source: 'pipe', aiGenerated: false, exitCode: 0 };
        }

        const cmd = tokens[0].toLowerCase();
        const args = tokens.slice(1);

        switch (cmd) {
            case 'findstr':
                return this.handleFindStrCommand(sessionId, args, String(stdin || ''));
            case 'find':
                return this.handleFindCommand(args, String(stdin || ''));
            case 'more':
                return { output: String(stdin || ''), source: 'filesystem', aiGenerated: false, exitCode: 0 };
            case 'sort':
                return this.handleSortCommand(sessionId, args, String(stdin || ''));
            default:
                return this.executeSingle(sessionId, normalized);
        }
    }

    generateAiOutput(sessionId, commandText, shell) {
        const context = {
            ...this.fs.getSessionContext(sessionId),
            hostname: this.hostname,
            shell
        };
        return this.ai.generateResponse(sessionId, commandText, context);
    }

    handleBuiltin(sessionId, cmd, args) {
        switch (cmd) {
            case 'ver':
                return { output: WINDOWS_PROFILE.banner, source: 'builtin', aiGenerated: false, exitCode: 0 };
            case 'hostname':
                return { output: this.hostname, source: 'builtin', aiGenerated: false, exitCode: 0 };
            case 'whoami':
                return this.handleWhoAmI(sessionId, args);
            case 'date':
                return {
                    output: args.some((arg) => arg.toLowerCase() === '/t')
                        ? formatShortDate()
                        : `The current date is: ${formatShortDate()}\nEnter the new date: (mm-dd-yy)`,
                    source: 'builtin',
                    aiGenerated: false,
                    exitCode: 0
                };
            case 'time':
                return {
                    output: args.some((arg) => arg.toLowerCase() === '/t')
                        ? formatShortTime()
                        : `The current time is: ${formatShortTime(new Date(), true)}\nEnter the new time: `,
                    source: 'builtin',
                    aiGenerated: false,
                    exitCode: 0
                };
            case 'echo':
                if (args.length === 0) {
                    return { output: 'ECHO is on.', source: 'builtin', aiGenerated: false, exitCode: 0 };
                }
                if (args.length === 1 && /^(on|off)$/i.test(args[0])) {
                    return { output: '', source: 'builtin', aiGenerated: false, exitCode: 0 };
                }
                return { output: args.join(' '), source: 'builtin', aiGenerated: false, exitCode: 0 };
            case 'cls':
                return { output: '\x1b[2J\x1b[H', source: 'builtin', aiGenerated: false, exitCode: 0 };
            case 'set':
                return this.handleSetCommand(sessionId, args);
            case 'where':
                return this.handleWhereCommand(args);
            case 'help':
                return this.handleHelpCommand(args);
            case 'vol':
                return this.handleVolCommand(sessionId, args);
            case 'title':
                return { output: '', source: 'builtin', aiGenerated: false, exitCode: 0 };
            default:
                return null;
        }
    }

    handleWhoAmI(sessionId, args) {
        const user = this.fs.getCurrentUser(sessionId);
        if (args.some((arg) => arg.toLowerCase() === '/priv')) {
            return { output: this.renderWhoAmIPrivileges(), source: 'builtin', aiGenerated: false, exitCode: 0 };
        }
        if (args.some((arg) => arg.toLowerCase() === '/groups')) {
            return { output: this.renderWhoAmIGroups(user), source: 'builtin', aiGenerated: false, exitCode: 0 };
        }
        if (args.some((arg) => arg.toLowerCase() === '/all')) {
            return { output: this.renderWhoAmIAll(user), source: 'builtin', aiGenerated: false, exitCode: 0 };
        }
        return { output: formatWindowsIdentity(user), source: 'builtin', aiGenerated: false, exitCode: 0 };
    }

    renderWhoAmIPrivileges() {
        return [
            'PRIVILEGES INFORMATION',
            '----------------------',
            '',
            'Privilege Name                Description                               State',
            '============================= ========================================= ========',
            'SeChangeNotifyPrivilege      Bypass traverse checking                  Enabled',
            'SeImpersonatePrivilege       Impersonate a client after authentication Enabled',
            'SeCreateGlobalPrivilege      Create global objects                     Enabled',
            'SeIncreaseWorkingSetPrivilege Increase a process working set           Disabled',
            'SeTimeZonePrivilege          Change the time zone                      Disabled',
            'SeBackupPrivilege            Back up files and directories             Enabled',
            'SeRestorePrivilege           Restore files and directories             Enabled',
            'SeDebugPrivilege             Debug programs                            Enabled'
        ].join('\n');
    }

    renderWhoAmIGroups(user) {
        return [
            'GROUP INFORMATION',
            '-----------------',
            '',
            'Group Name                                 Type             SID                                            Attributes',
            '========================================== ================ ============================================== ==================================================',
            'BUILTIN\\Administrators                    Alias            S-1-5-32-544                                   Enabled by default, Enabled group, Group owner',
            'NT AUTHORITY\\INTERACTIVE                  Well-known group S-1-5-4                                        Enabled by default, Enabled group',
            'NT AUTHORITY\\Authenticated Users         Well-known group S-1-5-11                                       Enabled by default, Enabled group',
            `${WINDOWS_PROFILE.computerName}\\${user.padEnd(30, ' ')} User             S-1-5-21-2974389551-1454471165-3811444697-500 Mandatory group, Enabled by default, Enabled group`
        ].join('\n');
    }

    renderWhoAmIAll(user) {
        return [
            'USER INFORMATION',
            '----------------',
            '',
            `User Name     SID`,
            `${formatWindowsIdentity(user).padEnd(13, ' ')} S-1-5-21-2974389551-1454471165-3811444697-500`,
            '',
            this.renderWhoAmIGroups(user),
            '',
            this.renderWhoAmIPrivileges()
        ].join('\n');
    }

    handleSetCommand(sessionId, args) {
        const env = this.getSessionEnvironment(sessionId);
        if (args.length === 0) {
            const lines = Object.keys(env)
                .sort((a, b) => a.localeCompare(b))
                .map((key) => `${key}=${env[key]}`);
            return { output: lines.join('\n'), source: 'builtin', aiGenerated: false, exitCode: 0 };
        }

        const joined = args.join(' ');
        const assignmentIndex = joined.indexOf('=');
        if (assignmentIndex >= 0) {
            const key = joined.slice(0, assignmentIndex).trim().toUpperCase();
            const value = joined.slice(assignmentIndex + 1);
            env[key] = this.expandEnvironmentReferences(sessionId, value);
            return { output: '', source: 'builtin', aiGenerated: false, exitCode: 0 };
        }

        const prefix = joined.trim().toUpperCase();
        const lines = Object.keys(env)
            .filter((key) => key.startsWith(prefix))
            .sort((a, b) => a.localeCompare(b))
            .map((key) => `${key}=${env[key]}`);

        if (lines.length === 0) {
            return { output: `Environment variable ${joined} not defined`, source: 'builtin', aiGenerated: false, exitCode: 1 };
        }

        return { output: lines.join('\n'), source: 'builtin', aiGenerated: false, exitCode: 0 };
    }

    handleWhereCommand(args) {
        const values = args.filter((arg) => !arg.startsWith('/'));
        if (!values.length) {
            return { output: 'INFO: Could not find files for the given pattern(s).', source: 'builtin', aiGenerated: false, exitCode: 1 };
        }

        const outputs = [];
        let exitCode = 1;
        for (const value of values) {
            const key = value.toLowerCase();
            if (KNOWN_EXECUTABLES.has(key)) {
                outputs.push(KNOWN_EXECUTABLES.get(key));
                exitCode = 0;
                continue;
            }

            if (/[?*]/.test(value)) {
                const regex = new RegExp(`^${escapeRegExp(value).replace(/\\\*/g, '.*').replace(/\\\?/g, '.')}$`, 'i');
                const matches = [...KNOWN_EXECUTABLES.entries()]
                    .filter(([name]) => regex.test(name))
                    .map(([, location]) => location);
                if (matches.length > 0) {
                    outputs.push(...matches);
                    exitCode = 0;
                    continue;
                }
            }

            outputs.push('INFO: Could not find files for the given pattern(s).');
        }

        return { output: outputs.join('\n'), source: 'builtin', aiGenerated: false, exitCode };
    }

    handleHelpCommand(args) {
        if (args.length > 0) {
            const topic = args[0].toLowerCase();
            const summary = HELP_TOPICS.get(topic);
            return {
                output: summary || `This command is not supported by the help utility: ${args[0]}`,
                source: 'builtin',
                aiGenerated: false,
                exitCode: summary ? 0 : 1
            };
        }

        return {
            output: [
                'For more information on a specific command, type HELP command-name',
                'ATTRIB   CD        CHDIR     COPY      DATE      DEL',
                'DIR      ECHO      FINDSTR   MD        MKDIR     MOVE',
                'RD       REN       RMDIR     SET       SORT      TIME',
                'TREE     TYPE      VER       VOL       WHERE'
            ].join('\n'),
            source: 'builtin',
            aiGenerated: false,
            exitCode: 0
        };
    }

    handleVolCommand(sessionId, args) {
        const currentDir = this.fs.getCurrentDir(sessionId);
        const driveToken = args.find((arg) => /^[A-Za-z]:/.test(arg)) || currentDir;
        const driveLetter = String(driveToken).charAt(0).toUpperCase();
        const metadata = getDriveMetadata(driveLetter);
        return {
            output: [` Volume in drive ${driveLetter} is ${metadata.label}`, ` Volume Serial Number is ${metadata.serial}`].join('\n'),
            source: 'builtin',
            aiGenerated: false,
            exitCode: 0
        };
    }

    handleFilesystem(sessionId, cmd, args) {
        switch (cmd) {
            case 'cd':
            case 'chdir':
                return this.handleCdCommand(sessionId, args);
            case 'dir':
                return this.handleDirCommand(sessionId, args);
            case 'type':
                return this.handleTypeCommand(sessionId, args);
            case 'copy':
                return this.handleCopyCommand(sessionId, args);
            case 'move':
                return this.handleMoveCommand(sessionId, args);
            case 'del':
            case 'erase':
                return this.handleDeleteCommand(sessionId, args);
            case 'mkdir':
            case 'md':
                return this.handleMkdirCommand(sessionId, args);
            case 'rmdir':
            case 'rd':
                return this.handleRmdirCommand(sessionId, args);
            case 'ren':
            case 'rename':
                return this.handleRenameCommand(sessionId, args);
            case 'tree':
                return this.handleTreeCommand(sessionId, args);
            case 'more':
                return this.handleMoreCommand(sessionId, args);
            case 'findstr':
                return this.handleFindStrCommand(sessionId, args);
            case 'sort':
                return this.handleSortCommand(sessionId, args);
            case 'attrib':
                return this.handleAttribCommand(sessionId, args);
            default:
                return null;
        }
    }

    handleCdCommand(sessionId, args) {
        const values = args.filter((arg) => arg.toLowerCase() !== '/d');
        if (values.length === 0) {
            return { output: this.fs.getCurrentDir(sessionId), source: 'filesystem', aiGenerated: false, exitCode: 0 };
        }

        const target = values.join(' ');
        const changed = this.fs.changeDirectory(sessionId, target);
        return {
            output: changed.success ? '' : changed.error,
            source: 'filesystem',
            aiGenerated: false,
            exitCode: changed.success ? 0 : 1
        };
    }

    parseDirArguments(args) {
        const options = {
            showHidden: false,
            bare: false,
            directoriesOnly: false,
            filesOnly: false,
            recursive: false
        };
        const values = [];

        for (const arg of args) {
            const lowered = arg.toLowerCase();
            if (lowered.startsWith('/')) {
                if (lowered === '/b') {
                    options.bare = true;
                    continue;
                }
                if (lowered === '/s') {
                    options.recursive = true;
                    continue;
                }
                if (lowered.startsWith('/a')) {
                    options.showHidden = true;
                    if (lowered.includes('-d')) {
                        options.filesOnly = true;
                    } else if (lowered.includes('d')) {
                        options.directoriesOnly = true;
                    }
                    continue;
                }
            }
            values.push(arg);
        }

        return { options, target: values[0] || '.' };
    }

    handleDirCommand(sessionId, args) {
        const { options, target } = this.parseDirArguments(args);
        const result = this.fs.listDirectory(sessionId, target, options);
        this.logFilesystem(sessionId, 'dir', target, result.success, result.error || null);
        return {
            output: result.success ? result.output : result.error,
            source: 'filesystem',
            aiGenerated: false,
            exitCode: result.success ? 0 : 1
        };
    }

    handleTypeCommand(sessionId, args) {
        if (!args.length) {
            return { output: 'The syntax of the command is incorrect.', source: 'filesystem', aiGenerated: false, exitCode: 1 };
        }

        const outputs = [];
        let exitCode = 0;
        for (const filePath of args) {
            if (filePath.toLowerCase() === 'nul') {
                continue;
            }

            const result = this.fs.readFile(sessionId, filePath);
            this.logFilesystem(sessionId, 'type', filePath, result.success, result.error || null);
            if (!result.success) {
                outputs.push(result.error);
                exitCode = 1;
                continue;
            }
            outputs.push(result.content);
        }

        return { output: outputs.join('\n'), source: 'filesystem', aiGenerated: false, exitCode };
    }

    handleCopyCommand(sessionId, args) {
        const values = args.filter((arg) => !arg.startsWith('/'));
        if (values.length < 2) {
            return { output: 'The syntax of the command is incorrect.', source: 'filesystem', aiGenerated: false, exitCode: 1 };
        }

        const source = values[0];
        const destination = values[1];
        let result;

        if (source.toLowerCase() === 'nul') {
            result = this.fs.writeFile(sessionId, destination, '', { append: false });
        } else {
            result = this.fs.copy(sessionId, source, destination, { recursive: false });
        }

        this.logFilesystem(sessionId, 'copy', `${source} -> ${destination}`, result.success, result.error || null);
        return {
            output: result.success ? '        1 file(s) copied.' : result.error,
            source: 'filesystem',
            aiGenerated: false,
            exitCode: result.success ? 0 : 1
        };
    }

    handleMoveCommand(sessionId, args) {
        const values = args.filter((arg) => !arg.startsWith('/'));
        if (values.length < 2) {
            return { output: 'The syntax of the command is incorrect.', source: 'filesystem', aiGenerated: false, exitCode: 1 };
        }

        const source = values[0];
        const destination = values[1];
        const result = this.fs.move(sessionId, source, destination);
        this.logFilesystem(sessionId, 'move', `${source} -> ${destination}`, result.success, result.error || null);
        return {
            output: result.success ? '        1 file(s) moved.' : result.error,
            source: 'filesystem',
            aiGenerated: false,
            exitCode: result.success ? 0 : 1
        };
    }

    handleDeleteCommand(sessionId, args) {
        const force = args.some((arg) => ['/f', '/q'].includes(arg.toLowerCase()));
        const values = args.filter((arg) => !arg.startsWith('/'));
        if (!values.length) {
            return { output: 'The syntax of the command is incorrect.', source: 'filesystem', aiGenerated: false, exitCode: 1 };
        }

        const outputs = [];
        let exitCode = 0;

        for (const target of values) {
            if (/[?*]/.test(target)) {
                const listed = this.fs.listDirectory(sessionId, target, { showHidden: true });
                if (!listed.success || !listed.entries || listed.entries.length === 0) {
                    outputs.push(`Could Not Find ${target}`);
                    exitCode = 1;
                    continue;
                }

                for (const entry of listed.entries) {
                    if (entry.node.type === 'directory') {
                        outputs.push('Access is denied.');
                        exitCode = 1;
                        continue;
                    }
                    const removed = this.fs.remove(sessionId, entry.displayPath, { force, recursive: false });
                    this.logFilesystem(sessionId, 'del', entry.displayPath, removed.success, removed.error || null);
                    if (!removed.success) {
                        outputs.push(removed.error);
                        exitCode = 1;
                    }
                }
                continue;
            }

            const stat = this.fs.statPath(sessionId, target);
            if (!stat.success) {
                outputs.push(`Could Not Find ${target}`);
                exitCode = 1;
                continue;
            }
            if (stat.node.type === 'directory') {
                outputs.push('Access is denied.');
                exitCode = 1;
                continue;
            }

            const removed = this.fs.remove(sessionId, target, { force, recursive: false });
            this.logFilesystem(sessionId, 'del', target, removed.success, removed.error || null);
            if (!removed.success) {
                outputs.push(removed.error);
                exitCode = 1;
            }
        }

        return { output: outputs.join('\n'), source: 'filesystem', aiGenerated: false, exitCode };
    }

    handleMkdirCommand(sessionId, args) {
        const values = args.filter((arg) => !arg.startsWith('/'));
        if (!values.length) {
            return { output: 'The syntax of the command is incorrect.', source: 'filesystem', aiGenerated: false, exitCode: 1 };
        }

        const outputs = [];
        for (const target of values) {
            const result = this.fs.createDirectory(sessionId, target, { parents: true });
            this.logFilesystem(sessionId, 'mkdir', target, result.success, result.error || null);
            if (!result.success) {
                outputs.push(result.error);
            }
        }

        return { output: outputs.join('\n'), source: 'filesystem', aiGenerated: false, exitCode: outputs.length ? 1 : 0 };
    }

    handleRmdirCommand(sessionId, args) {
        const recursive = args.some((arg) => arg.toLowerCase() === '/s');
        const values = args.filter((arg) => !arg.startsWith('/'));
        if (!values.length) {
            return { output: 'The syntax of the command is incorrect.', source: 'filesystem', aiGenerated: false, exitCode: 1 };
        }

        const outputs = [];
        let exitCode = 0;
        for (const target of values) {
            const stat = this.fs.statPath(sessionId, target);
            if (!stat.success) {
                outputs.push(stat.error);
                exitCode = 1;
                continue;
            }
            if (stat.node.type !== 'directory') {
                outputs.push('The directory name is invalid.');
                exitCode = 1;
                continue;
            }
            if (!recursive && Object.keys(stat.node.children || {}).length > 0) {
                outputs.push('The directory is not empty.');
                exitCode = 1;
                continue;
            }

            const result = this.fs.remove(sessionId, target, { recursive: true, force: true });
            this.logFilesystem(sessionId, 'rmdir', target, result.success, result.error || null);
            if (!result.success) {
                outputs.push(result.error);
                exitCode = 1;
            }
        }

        return { output: outputs.join('\n'), source: 'filesystem', aiGenerated: false, exitCode };
    }

    handleRenameCommand(sessionId, args) {
        if (args.length < 2) {
            return { output: 'The syntax of the command is incorrect.', source: 'filesystem', aiGenerated: false, exitCode: 1 };
        }

        const source = args[0];
        const destinationName = args[1];
        const stat = this.fs.statPath(sessionId, source);
        if (!stat.success) {
            return { output: stat.error, source: 'filesystem', aiGenerated: false, exitCode: 1 };
        }

        const parentDisplayPath = this.fs.toDisplayPath(path.posix.dirname(stat.fullPath));
        const destination = this.fs.joinDisplayPath(parentDisplayPath, destinationName);
        const result = this.fs.move(sessionId, source, destination);
        this.logFilesystem(sessionId, 'rename', `${source} -> ${destination}`, result.success, result.error || null);
        return {
            output: result.success ? '' : result.error,
            source: 'filesystem',
            aiGenerated: false,
            exitCode: result.success ? 0 : 1
        };
    }

    handleTreeCommand(sessionId, args) {
        const includeFiles = args.some((arg) => arg.toLowerCase() === '/f');
        const target = args.find((arg) => !arg.startsWith('/')) || '.';
        const stat = this.fs.statPath(sessionId, target);
        if (!stat.success) {
            return { output: stat.error, source: 'filesystem', aiGenerated: false, exitCode: 1 };
        }
        if (stat.node.type !== 'directory') {
            return { output: 'The directory name is invalid.', source: 'filesystem', aiGenerated: false, exitCode: 1 };
        }
        const driveInfo = getDriveMetadata(stat.displayPath.charAt(0));
        const lines = [
            `Folder PATH listing for volume ${driveInfo.label}`,
            `Volume serial number is ${driveInfo.serial}`,
            this.fs.toDisplayPath(stat.fullPath)
        ];

        const walk = (fullPath, prefix) => {
            const listed = this.fs.listDirectory(sessionId, this.fs.toDisplayPath(fullPath), { showHidden: false });
            if (!listed.success) {
                return;
            }

            const children = listed.entries.filter((entry) => entry.node.type === 'directory' || includeFiles);
            children.sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }));

            children.forEach((entry, index) => {
                const isLast = index === children.length - 1;
                lines.push(`${prefix}${isLast ? '\\---' : '+---'}${entry.name}`);
                if (entry.node.type === 'directory') {
                    walk(entry.fullPath, `${prefix}${isLast ? '    ' : '|   '}`);
                }
            });
        };

        walk(stat.fullPath, '');
        return { output: lines.join('\n'), source: 'filesystem', aiGenerated: false, exitCode: 0 };
    }

    handleMoreCommand(sessionId, args) {
        const values = args.filter((arg) => !arg.startsWith('/'));
        if (!values.length) {
            return { output: '', source: 'filesystem', aiGenerated: false, exitCode: 0 };
        }

        const outputs = [];
        let exitCode = 0;
        for (const target of values) {
            const result = this.fs.readFile(sessionId, target);
            if (!result.success) {
                outputs.push(result.error);
                exitCode = 1;
                continue;
            }
            outputs.push(result.content);
        }

        return { output: outputs.join('\n'), source: 'filesystem', aiGenerated: false, exitCode };
    }

    handleFindStrCommand(sessionId, args, inputText = null) {
        let ignoreCase = false;
        const values = [];
        for (const arg of args) {
            if (arg.toLowerCase() === '/i') {
                ignoreCase = true;
                continue;
            }
            values.push(arg);
        }

        if (values.length === 0) {
            return { output: 'FINDSTR: Cannot open input.', source: 'filesystem', aiGenerated: false, exitCode: 1 };
        }

        const pattern = values[0];
        const files = inputText === null ? values.slice(1) : [];
        let matcher;
        try {
            matcher = new RegExp(pattern, ignoreCase ? 'i' : '');
        } catch {
            matcher = new RegExp(escapeRegExp(pattern), ignoreCase ? 'i' : '');
        }

        const matched = [];
        if (inputText !== null) {
            const lines = String(inputText || '').split(/\r?\n/);
            for (const line of lines) {
                if (matcher.test(line)) {
                    matched.push(line);
                }
            }
            return { output: matched.join('\n'), source: 'filesystem', aiGenerated: false, exitCode: matched.length ? 0 : 1 };
        }

        if (files.length === 0) {
            return { output: 'FINDSTR: Cannot open input.', source: 'filesystem', aiGenerated: false, exitCode: 1 };
        }

        let exitCode = 1;
        for (const file of files) {
            const result = this.fs.readFile(sessionId, file);
            if (!result.success) {
                matched.push(result.error);
                continue;
            }
            const lines = String(result.content || '').split(/\r?\n/);
            for (const line of lines) {
                if (matcher.test(line)) {
                    matched.push(files.length > 1 ? `${file}:${line}` : line);
                    exitCode = 0;
                }
            }
        }

        return { output: matched.join('\n'), source: 'filesystem', aiGenerated: false, exitCode };
    }

    handleFindCommand(args, inputText) {
        const ignoreCase = args.some((arg) => arg.toLowerCase() === '/i');
        const values = args.filter((arg) => !arg.startsWith('/'));
        if (!values.length) {
            return { output: 'FIND: Parameter format not correct', source: 'filesystem', aiGenerated: false, exitCode: 1 };
        }
        const needle = ignoreCase ? values[0].toLowerCase() : values[0];
        const matched = String(inputText || '')
            .split(/\r?\n/)
            .filter((line) => (ignoreCase ? line.toLowerCase().includes(needle) : line.includes(needle)));
        return { output: matched.join('\n'), source: 'filesystem', aiGenerated: false, exitCode: matched.length ? 0 : 1 };
    }

    handleSortCommand(sessionId, args, inputText = null) {
        const reverse = args.some((arg) => arg.toLowerCase() === '/r');
        const values = args.filter((arg) => !arg.startsWith('/'));
        let lines;

        if (inputText !== null) {
            lines = String(inputText || '').split(/\r?\n/).filter((line) => line !== '');
        } else {
            if (!values.length) {
                return { output: '', source: 'filesystem', aiGenerated: false, exitCode: 0 };
            }
            const result = this.fs.readFile(sessionId, values[0]);
            if (!result.success) {
                return { output: result.error, source: 'filesystem', aiGenerated: false, exitCode: 1 };
            }
            lines = String(result.content || '').split(/\r?\n/).filter((line) => line !== '');
        }

        lines.sort((a, b) => a.localeCompare(b, undefined, { sensitivity: 'base' }));
        if (reverse) {
            lines.reverse();
        }

        return { output: lines.join('\n'), source: 'filesystem', aiGenerated: false, exitCode: 0 };
    }

    handleAttribCommand(sessionId, args) {
        const values = args.filter((arg) => !arg.startsWith('+') && !arg.startsWith('-'));
        const target = values[0] || '*';

        if (/[?*]/.test(target)) {
            const listed = this.fs.listDirectory(sessionId, target, { showHidden: true });
            if (!listed.success) {
                return { output: listed.error, source: 'filesystem', aiGenerated: false, exitCode: 1 };
            }
            const lines = listed.entries.map((entry) => this.formatAttribLine(entry.displayPath, entry.node));
            return { output: lines.join('\n'), source: 'filesystem', aiGenerated: false, exitCode: 0 };
        }

        const stat = this.fs.statPath(sessionId, target);
        if (!stat.success) {
            return { output: stat.error, source: 'filesystem', aiGenerated: false, exitCode: 1 };
        }
        return {
            output: this.formatAttribLine(stat.displayPath, stat.node),
            source: 'filesystem',
            aiGenerated: false,
            exitCode: 0
        };
    }

    formatAttribLine(displayPath, node) {
        const flags = [
            node.archive ? 'A' : ' ',
            node.system ? 'S' : ' ',
            node.hidden ? 'H' : ' ',
            node.readonly ? 'R' : ' '
        ].join(' ');
        return `${flags.padEnd(11, ' ')} ${displayPath}`;
    }

    async handleSpecial(sessionId, cmd, args, commandText) {
        switch (cmd) {
            case 'systeminfo':
                return { output: this.mockSystemInfo(), source: 'special', aiGenerated: false, exitCode: 0 };
            case 'tasklist':
                return { output: this.mockTaskList(args), source: 'special', aiGenerated: false, exitCode: 0 };
            case 'ipconfig':
                return { output: this.mockIpConfig(args), source: 'special', aiGenerated: false, exitCode: 0 };
            case 'netstat':
                return { output: this.mockNetstat(args), source: 'special', aiGenerated: false, exitCode: 0 };
            case 'ping':
                return { output: this.mockPing(args), source: 'special', aiGenerated: false, exitCode: 0 };
            case 'nslookup':
                return { output: this.mockNslookup(args), source: 'special', aiGenerated: false, exitCode: 0 };
            case 'tracert':
                return { output: this.mockTracert(args), source: 'special', aiGenerated: false, exitCode: 0 };
            case 'route':
                return { output: this.mockRoute(args), source: 'special', aiGenerated: false, exitCode: 0 };
            case 'arp':
                return { output: this.mockArp(), source: 'special', aiGenerated: false, exitCode: 0 };
            case 'net':
                return { output: this.mockNet(sessionId, args), source: 'special', aiGenerated: false, exitCode: 0 };
            case 'sc':
                return { output: this.mockSc(args), source: 'special', aiGenerated: false, exitCode: 0 };
            case 'schtasks':
                return { output: this.mockSchTasks(args), source: 'special', aiGenerated: false, exitCode: 0 };
            case 'wmic':
                return { output: this.mockWmic(args), source: 'special', aiGenerated: false, exitCode: 0 };
            case 'reg':
                return { output: this.mockReg(args), source: 'special', aiGenerated: false, exitCode: 0 };
            case 'driverquery':
                return { output: this.mockDriverQuery(), source: 'special', aiGenerated: false, exitCode: 0 };
            case 'taskkill':
                return this.handleTaskKill(args);
            case 'wevtutil':
                return { output: this.mockWevtUtil(args), source: 'special', aiGenerated: false, exitCode: 0 };
            case 'fsutil':
                return { output: this.mockFsUtil(args), source: 'special', aiGenerated: false, exitCode: 0 };
            case 'icacls':
                return this.handleIcacls(sessionId, args);
            case 'vssadmin':
                return { output: this.mockVssAdmin(args), source: 'special', aiGenerated: false, exitCode: 0 };
            case 'query':
            case 'qwinsta':
            case 'quser':
                return { output: this.mockSessions(sessionId), source: 'special', aiGenerated: false, exitCode: 0 };
            case 'powershell':
                return this.handlePowerShell(sessionId, args, commandText);
            case 'cmd':
                return this.handleCmdShell(sessionId, args);
            case 'curl':
                return this.handleCurl(sessionId, args);
            case 'certutil':
                return this.handleCertutil(sessionId, args);
            case 'python':
            case 'python3':
                return { output: 'Python 3.11.8', source: 'special', aiGenerated: false, exitCode: 0 };
            case 'node':
                return { output: 'v20.11.1', source: 'special', aiGenerated: false, exitCode: 0 };
            case 'npm':
                return { output: '10.2.4', source: 'special', aiGenerated: false, exitCode: 0 };
            case 'git':
                return { output: 'git version 2.43.0.windows.1', source: 'special', aiGenerated: false, exitCode: 0 };
            case 'ssh': {
                const host = args.find((arg) => !arg.startsWith('-')) || 'remote';
                return { output: `ssh: connect to host ${host} port 22: Connection timed out`, source: 'special', aiGenerated: false, exitCode: 255 };
            }
            case 'scp': {
                const host = args.find((arg) => arg.includes(':')) || 'remote';
                const target = host.split(':')[0] || 'remote';
                return { output: `ssh: connect to host ${target} port 22: Connection timed out\nlost connection`, source: 'special', aiGenerated: false, exitCode: 1 };
            }
            case 'exit':
                return { output: '', source: 'special', aiGenerated: false, exitCode: 0 };
            default:
                return null;
        }
    }

    mockSystemInfo() {
        return [
            `Host Name:                 ${WINDOWS_PROFILE.computerName}`,
            `OS Name:                   ${WINDOWS_PROFILE.osName}`,
            `OS Version:                10.0.${WINDOWS_PROFILE.buildNumber} N/A Build ${WINDOWS_PROFILE.buildNumber}`,
            'OS Manufacturer:           Microsoft Corporation',
            'OS Configuration:          Member Server',
            'OS Build Type:             Multiprocessor Free',
            'Registered Owner:          Windows User',
            'Registered Organization:   ',
            'Product ID:                00454-70000-00001-AAOEM',
            `Original Install Date:     ${WINDOWS_PROFILE.installDate}`,
            `System Boot Time:          ${WINDOWS_PROFILE.bootTime}`,
            'System Manufacturer:       VMware, Inc.',
            'System Model:              VMware7,1',
            `System Type:               ${WINDOWS_PROFILE.architecture}`,
            `Processor(s):              ${WINDOWS_PROFILE.processors} Processor(s) Installed.`,
            '                           [01]: Intel64 Family 6 Model 85 Stepping 7 GenuineIntel ~2394 Mhz',
            'BIOS Version:              VMware, Inc. VMW71.00V.21100432.B64.2110040300, 4/3/2021',
            `Windows Directory:         ${WINDOWS_PROFILE.systemRoot}`,
            `System Directory:          ${WINDOWS_PROFILE.systemDirectory}`,
            'Boot Device:               \\Device\\HarddiskVolume1',
            'System Locale:             en-us;English (United States)',
            'Input Locale:              en-us;English (United States)',
            `Time Zone:                 ${WINDOWS_PROFILE.timezone}`,
            `Total Physical Memory:     ${WINDOWS_PROFILE.totalMemoryMb.toLocaleString('en-US')} MB`,
            `Available Physical Memory: ${WINDOWS_PROFILE.freeMemoryMb.toLocaleString('en-US')} MB`,
            'Virtual Memory: Max Size:  9,408 MB',
            'Virtual Memory: Available: 6,102 MB',
            'Virtual Memory: In Use:    3,306 MB',
            `Domain:                    ${WINDOWS_PROFILE.domain}`,
            `Logon Server:              \\\\${WINDOWS_PROFILE.computerName}`,
            'Hotfix(s):                 4 Hotfix(s) Installed.',
            '                           [01]: KB5034439',
            '                           [02]: KB5035857',
            '                           [03]: KB5036620',
            '                           [04]: KB5037782',
            'Network Card(s):           1 NIC(s) Installed.',
            '                           [01]: Intel(R) 82574L Gigabit Network Connection',
            '                                 Connection Name: Ethernet0',
            '                                 DHCP Enabled:    No',
            '                                 IP address(es)',
            `                                 [01]: ${WINDOWS_PROFILE.localAddress}`
        ].join('\n');
    }

    mockTaskList(args) {
        if (args.some((arg) => arg.toLowerCase() === '/svc')) {
            return [
                'Image Name                     PID Services',
                '========================= ======== ============================================',
                'System                           4 N/A',
                'services.exe                   620 EventLog, Schedule, PlugPlay, Winmgmt',
                'svchost.exe                    892 Dnscache, LanmanWorkstation, Themes',
                'svchost.exe                    940 Dhcp, EventSystem, TermService',
                'sshd.exe                      1544 sshd',
                'w3wp.exe                      2084 W3SVC',
                'cmd.exe                       3240 N/A',
                'tasklist.exe                  3316 N/A'
            ].join('\n');
        }

        return [
            'Image Name                     PID Session Name        Session#    Mem Usage',
            '========================= ======== ================ =========== ============',
            'System Idle Process              0 Services                   0          8 K',
            'System                           4 Services                   0      1,248 K',
            'smss.exe                       340 Services                   0        856 K',
            'csrss.exe                      456 Services                   0      4,620 K',
            'wininit.exe                    512 Services                   0      3,432 K',
            'services.exe                   620 Services                   0      6,712 K',
            'lsass.exe                      668 Services                   0     17,920 K',
            'svchost.exe                    892 Services                   0      9,844 K',
            'sshd.exe                      1544 Services                   0      7,612 K',
            'w3wp.exe                      2084 Services                   0     28,480 K',
            'explorer.exe                  2412 Console                    1     38,712 K',
            'cmd.exe                       3240 Console                    1      4,820 K',
            'tasklist.exe                  3316 Console                    1      6,104 K'
        ].join('\n');
    }

    mockIpConfig(args) {
        if (args.some((arg) => arg.toLowerCase() === '/all')) {
            return [
                '',
                'Windows IP Configuration',
                '',
                `   Host Name . . . . . . . . . . . . : ${WINDOWS_PROFILE.computerName}`,
                `   Primary Dns Suffix  . . . . . . . : ${WINDOWS_PROFILE.dnsSuffix}`,
                '   Node Type . . . . . . . . . . . . : Hybrid',
                '   IP Routing Enabled. . . . . . . . : No',
                '   WINS Proxy Enabled. . . . . . . . : No',
                '',
                'Ethernet adapter Ethernet0:',
                '',
                '   Connection-specific DNS Suffix  . : corp.local',
                '   Description . . . . . . . . . . . : Intel(R) 82574L Gigabit Network Connection',
                `   Physical Address. . . . . . . . . : ${WINDOWS_PROFILE.macAddress}`,
                '   DHCP Enabled. . . . . . . . . . . : No',
                '   Autoconfiguration Enabled . . . . : Yes',
                `   IPv4 Address. . . . . . . . . . . : ${WINDOWS_PROFILE.localAddress}(Preferred)`,
                '   Subnet Mask . . . . . . . . . . . : 255.255.255.0',
                '   Default Gateway . . . . . . . . . : 192.168.56.1',
                '   DNS Servers . . . . . . . . . . . : 192.168.56.2',
                '                                       8.8.8.8',
                '   NetBIOS over Tcpip. . . . . . . . : Enabled'
            ].join('\n');
        }

        return [
            '',
            'Windows IP Configuration',
            '',
            'Ethernet adapter Ethernet0:',
            '',
            `   IPv4 Address. . . . . . . . . . . : ${WINDOWS_PROFILE.localAddress}`,
            '   Subnet Mask . . . . . . . . . . . : 255.255.255.0',
            '   Default Gateway . . . . . . . . . : 192.168.56.1'
        ].join('\n');
    }

    mockNetstat(args) {
        const withPid = args.some((arg) => arg.toLowerCase().includes('o'));
        const header = withPid
            ? '  Proto  Local Address          Foreign Address        State           PID'
            : '  Proto  Local Address          Foreign Address        State';
        const rows = withPid
            ? [
                '  TCP    0.0.0.0:22             0.0.0.0:0              LISTENING       1544',
                '  TCP    0.0.0.0:80             0.0.0.0:0              LISTENING       2084',
                '  TCP    0.0.0.0:3389           0.0.0.0:0              LISTENING       940',
                `  TCP    ${WINDOWS_PROFILE.localAddress}:49712 10.0.0.5:52344        ESTABLISHED     3240`,
                '  UDP    0.0.0.0:53             *:*                                    892'
            ]
            : [
                '  TCP    0.0.0.0:22             0.0.0.0:0              LISTENING',
                '  TCP    0.0.0.0:80             0.0.0.0:0              LISTENING',
                '  TCP    0.0.0.0:3389           0.0.0.0:0              LISTENING',
                `  TCP    ${WINDOWS_PROFILE.localAddress}:49712 10.0.0.5:52344        ESTABLISHED`
            ];

        return ['Active Connections', '', header, ...rows].join('\n');
    }

    mockPing(args) {
        const host = args.find((arg) => !arg.startsWith('-') && !arg.startsWith('/')) || '8.8.8.8';
        return [
            `Pinging ${host} with 32 bytes of data:`,
            `Reply from ${host}: bytes=32 time=24ms TTL=56`,
            `Reply from ${host}: bytes=32 time=23ms TTL=56`,
            `Reply from ${host}: bytes=32 time=25ms TTL=56`,
            `Reply from ${host}: bytes=32 time=24ms TTL=56`,
            '',
            `Ping statistics for ${host}:`,
            '    Packets: Sent = 4, Received = 4, Lost = 0 (0% loss),',
            'Approximate round trip times in milli-seconds:',
            '    Minimum = 23ms, Maximum = 25ms, Average = 24ms'
        ].join('\n');
    }

    mockNslookup(args) {
        const host = args.find((arg) => !arg.startsWith('-') && !arg.startsWith('/')) || 'example.com';
        return [
            'Server:  dns1.corp.local',
            'Address:  192.168.56.2',
            '',
            'Non-authoritative answer:',
            `Name:    ${host}`,
            'Address:  93.184.216.34'
        ].join('\n');
    }

    mockTracert(args) {
        const host = args.find((arg) => !arg.startsWith('-') && !arg.startsWith('/')) || '8.8.8.8';
        return [
            `Tracing route to ${host} over a maximum of 30 hops`,
            '',
            '  1    <1 ms    <1 ms    <1 ms  192.168.56.1',
            '  2     3 ms     3 ms     3 ms  10.10.0.1',
            '  3     8 ms     8 ms     8 ms  172.16.0.9',
            `  4    24 ms    24 ms    24 ms  ${host}`,
            '',
            'Trace complete.'
        ].join('\n');
    }

    mockRoute(args) {
        if (!args.length || args[0].toLowerCase() === 'print') {
            return [
                '===========================================================================',
                'Interface List',
                ' 12...00 0c 29 3e 5b 7a ......Intel(R) 82574L Gigabit Network Connection',
                '===========================================================================',
                '',
                'IPv4 Route Table',
                '===========================================================================',
                'Active Routes:',
                'Network Destination        Netmask          Gateway       Interface  Metric',
                '          0.0.0.0          0.0.0.0     192.168.56.1   192.168.56.23     25',
                '       10.0.0.0        255.0.0.0         On-link     192.168.56.23    281',
                '    192.168.56.0    255.255.255.0         On-link     192.168.56.23    281',
                '  192.168.56.23  255.255.255.255         On-link     192.168.56.23    281',
                '===========================================================================',
                'Persistent Routes:',
                '  None'
            ].join('\n');
        }
        return 'The route addition failed: Access is denied.';
    }

    mockArp() {
        return [
            `Interface: ${WINDOWS_PROFILE.localAddress} --- 0xc`,
            '  Internet Address      Physical Address      Type',
            '  192.168.56.1          00-50-56-c0-00-08     dynamic',
            '  192.168.56.2          00-50-56-e8-7b-11     dynamic',
            '  192.168.56.255        ff-ff-ff-ff-ff-ff     static'
        ].join('\n');
    }

    mockNet(sessionId, args) {
        const user = this.fs.getCurrentUser(sessionId);
        const subCommand = (args[0] || '').toLowerCase();

        switch (subCommand) {
            case 'user':
                return this.mockNetUser(user, args.slice(1));
            case 'localgroup':
                return this.mockNetLocalGroup(user, args.slice(1));
            case 'share':
                return this.mockNetShare();
            case 'accounts':
                return this.mockNetAccounts();
            case 'use':
                return this.mockNetUse(args.slice(1));
            default:
                return [
                    'The syntax of this command is:',
                    '',
                    'NET ACCOUNTS',
                    'NET LOCALGROUP [groupname]',
                    'NET USE',
                    'NET SHARE',
                    'NET USER [username]'
                ].join('\n');
        }
    }

    buildMockUserProfile(username, currentUser) {
        const resolvedUser = resolveWindowsAccountName(username || currentUser);
        if (resolvedUser === 'Administrator') {
            return {
                username: 'Administrator',
                fullName: 'Built-in account for administering the computer/domain',
                comment: 'Local Administrator Account',
                active: 'Yes',
                passwordRequired: 'Yes',
                userMayChangePassword: 'No',
                lastLogon: '4/13/2026 9:11 AM',
                localGroups: '*Administrators       *Remote Desktop Users',
                globalGroups: '*None'
            };
        }
        if (resolvedUser === 'Guest') {
            return {
                username: 'Guest',
                fullName: 'Built-in account for guest access to the computer/domain',
                comment: 'Built-in account for guest access',
                active: 'No',
                passwordRequired: 'No',
                userMayChangePassword: 'No',
                lastLogon: 'Never',
                localGroups: '*Guests',
                globalGroups: '*None'
            };
        }
        if (/svc|service/i.test(resolvedUser)) {
            return {
                username: resolvedUser,
                fullName: `${resolvedUser} service account`,
                comment: 'Managed service account',
                active: 'Yes',
                passwordRequired: 'Yes',
                userMayChangePassword: 'No',
                lastLogon: '4/12/2026 2:05 AM',
                localGroups: '*Users',
                globalGroups: '*None'
            };
        }

        return {
            username: resolvedUser,
            fullName: `${resolvedUser} local user`,
            comment: 'Local user account',
            active: 'Yes',
            passwordRequired: 'Yes',
            userMayChangePassword: 'Yes',
            lastLogon: resolvedUser === currentUser ? '4/13/2026 9:11 AM' : '4/12/2026 6:42 PM',
            localGroups: resolvedUser === currentUser ? '*Administrators       *Remote Desktop Users' : '*Users',
            globalGroups: '*None'
        };
    }

    mockNetUser(user, args) {
        if (!args.length) {
            const accountLines = ['Administrator', 'DefaultAccount', 'Guest'];
            if (!accountLines.includes(user)) {
                accountLines.push(user);
            }
            accountLines.push('backupsvc');
            return [
                `User accounts for \\\\${WINDOWS_PROFILE.computerName}`,
                '',
                '-------------------------------------------------------------------------------',
                accountLines.slice(0, 3).map((name) => name.padEnd(24, ' ')).join(''),
                accountLines.slice(3).map((name) => name.padEnd(24, ' ')).join('').trimEnd(),
                'The command completed successfully.'
            ].join('\n');
        }

        const profile = this.buildMockUserProfile(args[0], user);
        return [
            `User name                    ${profile.username}`,
            `Full Name                    ${profile.fullName}`,
            `Comment                      ${profile.comment}`,
            "User's comment               ",
            'Country/region code          000 (System Default)',
            `Account active               ${profile.active}`,
            'Account expires              Never',
            '',
            'Password last set            4/2/2026 11:15 AM',
            'Password expires             Never',
            'Password changeable          4/2/2026 11:15 AM',
            `Password required            ${profile.passwordRequired}`,
            `User may change password     ${profile.userMayChangePassword}`,
            '',
            'Workstations allowed         All',
            'Logon script                 ',
            'User profile                 ',
            'Home directory               ',
            `Last logon                   ${profile.lastLogon}`,
            '',
            `Local Group Memberships      ${profile.localGroups}`,
            `Global Group memberships     ${profile.globalGroups}`,
            'The command completed successfully.'
        ].join('\n');
    }

    mockNetLocalGroup(user, args) {
        const group = (args[0] || '').toLowerCase();
        if (!group) {
            return [
                `Aliases for \\\\${WINDOWS_PROFILE.computerName}`,
                '',
                '-------------------------------------------------------------------------------',
                '*Administrators',
                '*Remote Desktop Users',
                '*Users',
                'The command completed successfully.'
            ].join('\n');
        }

        let members = ['Administrator'];
        if (group.includes('remote')) {
            members = ['Administrator', user];
        } else if (group.includes('users')) {
            members = ['DefaultAccount', 'Guest'];
            if (!members.includes(user)) {
                members.push(user);
            }
        } else if (group.includes('administrators') && user !== 'Administrator') {
            members.push(user);
        }

        return [
            `Alias name     ${args[0]}`,
            'Comment        Members can fully administer the computer/domain',
            '',
            'Members',
            '',
            '-------------------------------------------------------------------------------',
            ...members,
            'The command completed successfully.'
        ].join('\n');
    }

    mockNetShare() {
        return [
            'Share name   Resource                        Remark',
            '',
            '-------------------------------------------------------------------------------',
            'ADMIN$       C:\\Windows                      Remote Admin',
            'C$           C:\\                             Default share',
            'IPC$                                         Remote IPC',
            'Public       C:\\Users\\Public',
            'The command completed successfully.'
        ].join('\n');
    }

    mockNetAccounts() {
        return [
            'Force user logoff how long after time expires?:       Never',
            'Minimum password age (days):                          0',
            'Maximum password age (days):                          Unlimited',
            'Minimum password length:                              8',
            'Length of password history maintained:                24',
            'Lockout threshold:                                    Never',
            'Lockout duration (minutes):                           30',
            'Lockout observation window (minutes):                 30',
            'Computer role:                                        SERVER',
            'The command completed successfully.'
        ].join('\n');
    }

    mockNetUse(args) {
        const lowered = args.map((arg) => arg.toLowerCase());
        if (!args.length) {
            return [
                'New connections will be remembered.',
                '',
                'Status       Local     Remote                    Network',
                '-------------------------------------------------------------------------------',
                'OK           Z:        \\\\WIN-FILE01\\Public        Microsoft Windows Network',
                'Disconnected Y:        \\\\WIN-BACKUP\\Data         Microsoft Windows Network',
                'The command completed successfully.'
            ].join('\n');
        }
        if (lowered.includes('/delete')) {
            return 'The network connection could not be found.';
        }
        if (/^[a-z]:$/i.test(args[0]) && args[1] && args[1].startsWith('\\\\')) {
            return 'The command completed successfully.';
        }
        if (args[0].startsWith('\\\\')) {
            return 'System error 53 has occurred.\n\nThe network path was not found.';
        }
        return 'The syntax of this command is:\n\nNET USE [devicename | *] [\\computer\\share[\\volume] [password | *]]';
    }

    mockSc(args) {
        const action = (args[0] || '').toLowerCase();
        const service = args[1] || 'sshd';
        if (action === 'query') {
            return [
                `SERVICE_NAME: ${service}`,
                '        TYPE               : 10  WIN32_OWN_PROCESS',
                '        STATE              : 4  RUNNING',
                '                                (STOPPABLE, NOT_PAUSABLE, ACCEPTS_SHUTDOWN)',
                '        WIN32_EXIT_CODE    : 0  (0x0)',
                '        SERVICE_EXIT_CODE  : 0  (0x0)',
                '        CHECKPOINT         : 0x0',
                '        WAIT_HINT          : 0x0'
            ].join('\n');
        }
        if (action === 'qc') {
            return [
                `[SC] QueryServiceConfig SUCCESS`,
                '',
                `SERVICE_NAME: ${service}`,
                '        TYPE               : 10  WIN32_OWN_PROCESS',
                '        START_TYPE         : 2   AUTO_START',
                '        ERROR_CONTROL      : 1   NORMAL',
                `        BINARY_PATH_NAME   : C:\\Windows\\System32\\OpenSSH\\${service}.exe`,
                '        LOAD_ORDER_GROUP   :',
                '        TAG                : 0',
                '        DISPLAY_NAME       : OpenSSH SSH Server',
                '        DEPENDENCIES       :',
                '        SERVICE_START_NAME : LocalSystem'
            ].join('\n');
        }
        if (action === 'start') {
            return `[SC] StartService SUCCESS`;
        }
        if (action === 'stop') {
            return '[SC] ControlService SUCCESS';
        }
        return 'DESCRIPTION:\n        SC is a command line program used for communicating with the\n        Service Control Manager and services.';
    }

    mockSchTasks(args) {
        const lower = args.map((arg) => arg.toLowerCase());
        if (lower.includes('/fo') && lower.includes('list')) {
            return [
                `HostName:                             ${WINDOWS_PROFILE.computerName}`,
                'TaskName:                             \\ServerManager',
                'Next Run Time:                        N/A',
                'Status:                               Ready',
                'Logon Mode:                           Interactive/Background',
                '',
                `HostName:                             ${WINDOWS_PROFILE.computerName}`,
                'TaskName:                             \\Windows Defender Scheduled Scan',
                'Next Run Time:                        4/14/2026 2:00:00 AM',
                'Status:                               Ready',
                'Logon Mode:                           Interactive/Background'
            ].join('\n');
        }

        return [
            'Folder: \\',
            'TaskName                         Next Run Time          Status',
            '================================ ====================== ===============',
            '\\ServerManager                  N/A                    Ready',
            '\\Windows Defender Scheduled Scan 4/14/2026 2:00:00 AM Ready',
            '\\MicrosoftEdgeUpdateTaskMachineCore 4/14/2026 3:00:00 AM Ready'
        ].join('\n');
    }

    mockWmic(args) {
        const lowered = args.map((arg) => arg.toLowerCase());
        if (lowered.includes('os') && lowered.includes('get')) {
            return [
                'BuildNumber  Caption                                   Version',
                `${WINDOWS_PROFILE.buildNumber.padEnd(12, ' ')} ${WINDOWS_PROFILE.osName.padEnd(40, ' ')} ${WINDOWS_PROFILE.version}`
            ].join('\n');
        }
        if (lowered.includes('process') && lowered.includes('get')) {
            return [
                'Name                     ProcessId',
                'cmd.exe                  3240',
                'explorer.exe             2412',
                'services.exe             620',
                'sshd.exe                 1544',
                'w3wp.exe                 2084'
            ].join('\n');
        }
        if (lowered.includes('qfe')) {
            return [
                'Caption                                     HotFixID   InstalledOn',
                'Security Update                              KB5034439  2/14/2026',
                'Security Update                              KB5035857  3/12/2026',
                'Update                                       KB5036620  4/2/2026'
            ].join('\n');
        }
        return 'No Instance(s) Available.';
    }

    mockReg(args) {
        const action = (args[0] || '').toLowerCase();
        if (action !== 'query') {
            return 'ERROR: Invalid syntax.\nType "REG QUERY /?" for usage.';
        }

        const key = args[1] || '';
        if (/currentversion/i.test(key)) {
            return [
                'HKEY_LOCAL_MACHINE\\SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion',
                '    ProductName    REG_SZ    Microsoft Windows Server 2022 Datacenter',
                `    CurrentBuild   REG_SZ    ${WINDOWS_PROFILE.buildNumber}`,
                '    ReleaseId      REG_SZ    21H2',
                '    InstallationType REG_SZ  Server'
            ].join('\n');
        }
        if (/\\run$/i.test(key)) {
            return [
                'HKEY_LOCAL_MACHINE\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Run',
                '    SecurityHealth REG_EXPAND_SZ    %windir%\\system32\\SecurityHealthSystray.exe',
                '    VMware Tools   REG_SZ           "C:\\Program Files\\VMware\\VMware Tools\\vmtoolsd.exe" -n vmusr'
            ].join('\n');
        }
        return 'ERROR: The system was unable to find the specified registry key or value.';
    }

    mockDriverQuery() {
        return [
            'Module Name  Display Name                     Driver Type  Link Date',
            '===========  ================================ =========== =====================',
            'ACPI         Microsoft ACPI Driver            Kernel      6/21/2006 6:21:55 AM',
            'afd          Ancillary Function Driver for Winsock Kernel      12/7/2019 9:07:13 PM',
            'dxgkrnl      DirectX Graphics Kernel          Kernel      12/7/2019 9:07:13 PM',
            'netbt        NetBIOS over Tcpip               Kernel      12/7/2019 9:07:13 PM',
            'vmx86        VMware kernel module             Kernel      4/3/2021 11:12:00 AM'
        ].join('\n');
    }

    handleTaskKill(args) {
        const output = this.mockTaskKill(args);
        const exitCode = /^ERROR:/i.test(output) ? 1 : 0;
        return { output, source: 'special', aiGenerated: false, exitCode };
    }

    mockTaskKill(args) {
        const lowered = args.map((arg) => arg.toLowerCase());
        const pidIndex = lowered.findIndex((arg) => arg === '/pid');
        const imageIndex = lowered.findIndex((arg) => arg === '/im');
        const force = lowered.includes('/f');
        const targetPid = pidIndex >= 0 && args[pidIndex + 1] ? args[pidIndex + 1] : null;
        const targetImage = imageIndex >= 0 && args[imageIndex + 1] ? args[imageIndex + 1] : null;

        if (!targetPid && !targetImage) {
            return 'ERROR: The process "" not found.';
        }
        if (targetPid === '4') {
            return 'ERROR: The process with PID 4 could not be terminated.\nReason: Access is denied.';
        }
        if (targetPid) {
            return `SUCCESS: The process with PID ${targetPid} has been terminated${force ? '' : ''}.`;
        }
        return `SUCCESS: The process "${targetImage}" with PID 3240 has been terminated.`;
    }

    mockWevtUtil(args) {
        const action = (args[0] || '').toLowerCase();
        if (action === 'el') {
            return [
                'Application',
                'Security',
                'System',
                'Windows PowerShell',
                'Microsoft-Windows-TerminalServices-LocalSessionManager/Operational',
                'Microsoft-Windows-Windows Defender/Operational'
            ].join('\n');
        }
        if (action === 'qe') {
            const logName = args[1] || 'Security';
            return [
                `Event[0]:`,
                `  Log Name: ${logName}`,
                '  Source: Microsoft-Windows-Security-Auditing',
                '  Date: 2026-04-13T09:11:26.000',
                '  Event ID: 4624',
                '  Task: Logon',
                '  Level: Information',
                '  Opcode: Info',
                '  Keywords: Audit Success',
                '  Description:',
                'An account was successfully logged on.',
                '',
                'Event[1]:',
                `  Log Name: ${logName}`,
                '  Source: Service Control Manager',
                '  Date: 2026-04-13T09:02:13.000',
                '  Event ID: 7036',
                '  Description:',
                'The OpenSSH SSH Server service entered the running state.'
            ].join('\n');
        }
        return 'Failed to open the event log.';
    }

    mockFsUtil(args) {
        const lowered = args.map((arg) => arg.toLowerCase());
        if (lowered[0] === 'fsinfo' && lowered[1] === 'drives') {
            return 'Drives: C:\\ D:\\';
        }
        if (lowered[0] === 'fsinfo' && lowered[1] === 'volumeinfo') {
            const driveLetter = (args[2] || 'C:').charAt(0).toUpperCase();
            const drive = getDriveMetadata(driveLetter);
            return [
                `Volume Name : ${drive.label}`,
                `Volume Serial Number : 0x${drive.serial.replace('-', '')}`,
                'Max Component Length : 255',
                'File System Name : NTFS',
                'Supports Case-sensitive filenames',
                'Supports Unicode in filenames'
            ].join('\n');
        }
        if (lowered[0] === 'behavior' && lowered[1] === 'query') {
            return 'DisableDeleteNotify = 0';
        }
        return 'Usage : fsutil behavior query | fsutil fsinfo drives | fsutil fsinfo volumeinfo <drive>';
    }

    handleIcacls(sessionId, args) {
        const target = args.find((arg) => !arg.startsWith('/'));
        if (!target) {
            return { output: 'Successfully processed 0 files; Failed processing 0 files', source: 'special', aiGenerated: false, exitCode: 0 };
        }

        const stat = this.fs.statPath(sessionId, target);
        if (!stat.success) {
            return { output: stat.error, source: 'special', aiGenerated: false, exitCode: 1 };
        }

        const currentUser = this.fs.getCurrentUser(sessionId);
        return {
            output: [
                `${stat.displayPath} NT AUTHORITY\\SYSTEM:(I)(F)`,
                `${' '.repeat(stat.displayPath.length)} BUILTIN\\Administrators:(I)(F)`,
                `${' '.repeat(stat.displayPath.length)} ${WINDOWS_PROFILE.computerName}\\${currentUser}:(I)(F)`,
                'Successfully processed 1 files; Failed processing 0 files'
            ].join('\n'),
            source: 'special',
            aiGenerated: false,
            exitCode: 0
        };
    }

    mockVssAdmin(args) {
        const lowered = args.map((arg) => arg.toLowerCase());
        if (lowered.includes('writers')) {
            return [
                'Writer name: "Task Scheduler Writer"',
                '   Writer Id: {d61d61a8-8c3c-4b45-95da-67fdc68d4c9d}',
                '   Writer Instance Id: {1f8d26f0-bb60-44de-9f10-a0fe3673d299}',
                '   State: [1] Stable',
                '   Last error: No error',
                '',
                'Writer name: "System Writer"',
                '   State: [1] Stable',
                '   Last error: No error'
            ].join('\n');
        }
        if (lowered.includes('shadows')) {
            return [
                'Contents of shadow copy set ID: {d4d2f4dd-32d0-4d49-a9aa-73b8132ffb91}',
                '   Contained 1 shadow copies at creation time: 4/12/2026 2:00:04 AM',
                '      Shadow Copy ID: {9f742d67-16c6-46a2-a2a3-70994267ef1e}',
                '         Original Volume: (C:)\\\\?\\Volume{4f07c17d-1f59-11ed-97dc-806e6f6e6963}\\',
                '         Shadow Copy Volume: \\\\?\\GLOBALROOT\\Device\\HarddiskVolumeShadowCopy3',
                '         Originating Machine: WIN-SRV2022',
                '         Service Machine: WIN-SRV2022',
                '         Provider: Microsoft Software Shadow Copy provider 1.0',
                '         Type: ClientAccessible'
            ].join('\n');
        }
        return 'vssadmin 1.1 - Volume Shadow Copy Service administrative command-line tool';
    }

    mockSessions(sessionId) {
        const activeUser = this.fs.getCurrentUser(sessionId);
        return [
            ' USERNAME              SESSIONNAME        ID  STATE   IDLE TIME  LOGON TIME',
            `>${activeUser.padEnd(21, ' ')} console             1  Active      none   4/13/2026 9:11 AM`,
            ' backupsvc                                 2  Disc        3:12   4/13/2026 7:02 AM'
        ].join('\n');
    }

    parsePowerShellArguments(args) {
        const named = new Map();
        const positional = [];

        for (let index = 0; index < args.length; index += 1) {
            const token = args[index];
            if (/^-/.test(token)) {
                const key = token.replace(/^-+/, '').toLowerCase();
                const next = args[index + 1];
                if (!next || /^-/.test(next)) {
                    named.set(key, true);
                    continue;
                }

                if (named.has(key)) {
                    const existing = named.get(key);
                    named.set(key, Array.isArray(existing) ? [...existing, next] : [existing, next]);
                } else {
                    named.set(key, next);
                }
                index += 1;
                continue;
            }

            positional.push(token);
        }

        return { named, positional };
    }

    formatPowerShellTable(items, columns) {
        if (!items.length) {
            return '';
        }

        const widths = columns.map((column) => {
            const header = column.header || column.key;
            return Math.max(
                header.length,
                ...items.map((item) => String(item[column.key] ?? '').length)
            );
        });

        const renderCell = (value, width, align = 'left') => {
            const text = String(value ?? '');
            return align === 'right'
                ? text.padStart(width, ' ')
                : text.padEnd(width, ' ');
        };

        const headerLine = columns
            .map((column, index) => renderCell(column.header || column.key, widths[index], column.align))
            .join(' ')
            .trimEnd();
        const separatorLine = widths.map((width) => '-'.repeat(width)).join(' ');
        const rows = items.map((item) => columns
            .map((column, index) => renderCell(item[column.key] ?? '', widths[index], column.align))
            .join(' ')
            .trimEnd());

        return [headerLine, separatorLine, ...rows].join('\n');
    }

    formatPowerShellList(items, propertyOrder) {
        if (!items.length) {
            return '';
        }

        return items.map((item) => {
            const keys = (propertyOrder && propertyOrder.length ? propertyOrder : Object.keys(item))
                .filter((key) => item[key] !== undefined);
            const width = Math.max(...keys.map((key) => key.length), 0);
            return keys.map((key) => `${key.padEnd(width, ' ')} : ${item[key]}`).join('\n');
        }).join('\n\n');
    }

    getMockServiceEntries() {
        return [
            { Status: 'Running', Name: 'EventLog', DisplayName: 'Windows Event Log', StartType: 'Automatic', ServiceType: 'Win32OwnProcess', CanStop: 'False' },
            { Status: 'Running', Name: 'LanmanServer', DisplayName: 'Server', StartType: 'Automatic', ServiceType: 'Win32ShareProcess', CanStop: 'True' },
            { Status: 'Running', Name: 'Schedule', DisplayName: 'Task Scheduler', StartType: 'Automatic', ServiceType: 'Win32OwnProcess', CanStop: 'True' },
            { Status: 'Running', Name: 'sshd', DisplayName: 'OpenSSH SSH Server', StartType: 'Automatic', ServiceType: 'Win32OwnProcess', CanStop: 'True' },
            { Status: 'Running', Name: 'TermService', DisplayName: 'Remote Desktop Services', StartType: 'Manual', ServiceType: 'Win32ShareProcess', CanStop: 'True' },
            { Status: 'Running', Name: 'Winmgmt', DisplayName: 'Windows Management Instrumentation', StartType: 'Automatic', ServiceType: 'Win32OwnProcess', CanStop: 'True' },
            { Status: 'Running', Name: 'W3SVC', DisplayName: 'World Wide Web Publishing Service', StartType: 'Automatic', ServiceType: 'Win32OwnProcess', CanStop: 'True' },
            { Status: 'Stopped', Name: 'Spooler', DisplayName: 'Print Spooler', StartType: 'Automatic', ServiceType: 'Win32OwnProcess', CanStop: 'True' }
        ];
    }

    getMockProcessEntries() {
        return [
            { Handles: '0', 'NPM(K)': '0', 'PM(K)': '1', 'WS(K)': '8', 'CPU(s)': '', Id: '0', SI: '0', ProcessName: 'Idle', Path: '', Company: 'Microsoft Corporation' },
            { Handles: '160', 'NPM(K)': '8', 'PM(K)': '1248', 'WS(K)': '5320', 'CPU(s)': '0.05', Id: '4', SI: '0', ProcessName: 'System', Path: '', Company: 'Microsoft Corporation' },
            { Handles: '612', 'NPM(K)': '16', 'PM(K)': '6712', 'WS(K)': '13844', 'CPU(s)': '1.30', Id: '620', SI: '0', ProcessName: 'services', Path: 'C:\\Windows\\System32\\services.exe', Company: 'Microsoft Corporation' },
            { Handles: '684', 'NPM(K)': '18', 'PM(K)': '9844', 'WS(K)': '18212', 'CPU(s)': '2.14', Id: '892', SI: '0', ProcessName: 'svchost', Path: 'C:\\Windows\\System32\\svchost.exe', Company: 'Microsoft Corporation' },
            { Handles: '228', 'NPM(K)': '12', 'PM(K)': '7612', 'WS(K)': '13240', 'CPU(s)': '0.17', Id: '1544', SI: '0', ProcessName: 'sshd', Path: 'C:\\Windows\\System32\\OpenSSH\\sshd.exe', Company: 'Microsoft Corporation' },
            { Handles: '742', 'NPM(K)': '44', 'PM(K)': '28480', 'WS(K)': '44360', 'CPU(s)': '4.81', Id: '2084', SI: '0', ProcessName: 'w3wp', Path: 'C:\\Windows\\System32\\inetsrv\\w3wp.exe', Company: 'Microsoft Corporation' },
            { Handles: '988', 'NPM(K)': '52', 'PM(K)': '38712', 'WS(K)': '52120', 'CPU(s)': '6.24', Id: '2412', SI: '1', ProcessName: 'explorer', Path: 'C:\\Windows\\explorer.exe', Company: 'Microsoft Corporation' },
            { Handles: '156', 'NPM(K)': '8', 'PM(K)': '4820', 'WS(K)': '9128', 'CPU(s)': '0.03', Id: '3240', SI: '1', ProcessName: 'cmd', Path: 'C:\\Windows\\System32\\cmd.exe', Company: 'Microsoft Corporation' },
            { Handles: '192', 'NPM(K)': '10', 'PM(K)': '6104', 'WS(K)': '10412', 'CPU(s)': '0.00', Id: '3316', SI: '1', ProcessName: 'tasklist', Path: 'C:\\Windows\\System32\\tasklist.exe', Company: 'Microsoft Corporation' }
        ];
    }

    getMockLocalUserEntries(sessionId) {
        const currentUser = this.fs.getCurrentUser(sessionId);
        const userNames = ['Administrator', 'DefaultAccount', 'Guest', 'backupsvc'];
        if (!userNames.includes(currentUser)) {
            userNames.splice(1, 0, currentUser);
        }

        return userNames.map((username) => {
            const profile = this.buildMockUserProfile(username, currentUser);
            return {
                Name: profile.username,
                Enabled: profile.active === 'Yes' ? 'True' : 'False',
                Description: profile.comment,
                FullName: profile.fullName,
                LastLogon: profile.lastLogon,
                PasswordRequired: profile.passwordRequired === 'Yes' ? 'True' : 'False',
                PrincipalSource: 'Local',
                ObjectClass: 'User'
            };
        });
    }

    formatPowerShellFileMode(node) {
        return `${node.type === 'directory' ? 'd' : '-'}${node.archive ? 'a' : '-'}${node.readonly ? 'r' : '-'}${node.hidden ? 'h' : '-'}${node.system ? 's' : '-'}-`;
    }

    normalizePowerShellRegistryPath(rawPath) {
        const trimmed = String(rawPath || '').replace(/^['"]|['"]$/g, '');
        if (!trimmed) {
            return '';
        }

        if (/^Registry::/i.test(trimmed)) {
            return trimmed.replace(/^Registry::/i, '');
        }
        if (/^HKLM:\\/i.test(trimmed)) {
            return trimmed.replace(/^HKLM:\\/i, 'HKEY_LOCAL_MACHINE\\');
        }
        if (/^HKCU:\\/i.test(trimmed)) {
            return trimmed.replace(/^HKCU:\\/i, 'HKEY_CURRENT_USER\\');
        }
        return trimmed;
    }

    buildPowerShellRegistryItem(requestedPath) {
        const normalizedPath = this.normalizePowerShellRegistryPath(requestedPath);
        const parts = normalizedPath.split('\\').filter(Boolean);
        const childName = parts[parts.length - 1] || normalizedPath;
        const parentPath = parts.slice(0, -1).join('\\');
        const drive = normalizedPath.startsWith('HKEY_CURRENT_USER') ? 'HKCU' : 'HKLM';
        const metadata = {
            PSPath: `Microsoft.PowerShell.Core\\Registry::${normalizedPath}`,
            PSParentPath: `Microsoft.PowerShell.Core\\Registry::${parentPath}`,
            PSChildName: childName,
            PSDrive: drive,
            PSProvider: 'Microsoft.PowerShell.Core\\Registry'
        };

        if (/windows nt\\currentversion$/i.test(normalizedPath)) {
            return {
                SystemRoot: WINDOWS_PROFILE.systemRoot,
                ProductName: WINDOWS_PROFILE.osName,
                CurrentBuild: WINDOWS_PROFILE.buildNumber,
                ReleaseId: '21H2',
                InstallationType: 'Server',
                RegisteredOwner: 'Windows User',
                ...metadata
            };
        }

        if (/windows\\currentversion\\run$/i.test(normalizedPath)) {
            return {
                SecurityHealth: '%windir%\\system32\\SecurityHealthSystray.exe',
                'VMware Tools': '"C:\\Program Files\\VMware\\VMware Tools\\vmtoolsd.exe" -n vmusr',
                ...metadata
            };
        }

        return null;
    }

    buildPowerShellFileItem(sessionId, requestedPath) {
        const stat = this.fs.statPath(sessionId, requestedPath);
        if (!stat.success) {
            return { success: false, error: stat.error };
        }

        const displayPath = stat.displayPath;
        const parsed = path.win32.parse(displayPath);
        const timestamp = formatDateTime(new Date(stat.node.mtime), true);
        const attributes = [];
        if (stat.node.type === 'directory') {
            attributes.push('Directory');
        }
        if (stat.node.archive) {
            attributes.push('Archive');
        }
        if (stat.node.hidden) {
            attributes.push('Hidden');
        }
        if (stat.node.readonly) {
            attributes.push('ReadOnly');
        }
        if (stat.node.system) {
            attributes.push('System');
        }

        const item = {
            PSPath: `Microsoft.PowerShell.Core\\FileSystem::${displayPath}`,
            PSParentPath: `Microsoft.PowerShell.Core\\FileSystem::${parsed.dir || parsed.root}`,
            PSChildName: parsed.base || displayPath,
            PSDrive: displayPath.charAt(0),
            PSProvider: 'Microsoft.PowerShell.Core\\FileSystem',
            PSIsContainer: stat.node.type === 'directory' ? 'True' : 'False',
            Mode: this.formatPowerShellFileMode(stat.node),
            BaseName: parsed.name || parsed.base || displayPath,
            Target: '{}',
            LinkType: '',
            Name: parsed.base || displayPath,
            FullName: displayPath,
            Parent: parsed.dir || parsed.root,
            Exists: 'True',
            Root: parsed.root || `${displayPath.charAt(0)}:\\`,
            Extension: parsed.ext || '',
            CreationTime: timestamp,
            CreationTimeUtc: timestamp,
            LastAccessTime: timestamp,
            LastAccessTimeUtc: timestamp,
            LastWriteTime: timestamp,
            LastWriteTimeUtc: timestamp,
            Attributes: attributes.join(', ')
        };

        if (stat.node.type === 'file') {
            item.Length = Buffer.byteLength(stat.node.content || '', 'utf8');
        }

        return { success: true, item };
    }

    filterPowerShellItems(items, propertyKey, rawFilter) {
        const patterns = splitDelimitedValues(rawFilter);
        if (!patterns.length) {
            return items;
        }

        return items.filter((item) => patterns.some((pattern) => wildcardPatternToRegExp(pattern).test(String(item[propertyKey] || ''))));
    }

    handlePowerShellGetService(args) {
        const parsed = this.parsePowerShellArguments(args);
        const rawFilter = parsed.named.get('name') || parsed.named.get('displayname') || parsed.positional[0] || '';
        const propertyKey = parsed.named.get('displayname') ? 'DisplayName' : 'Name';
        const items = this.filterPowerShellItems(this.getMockServiceEntries(), propertyKey, rawFilter);
        if (!items.length) {
            return {
                output: `Get-Service: Cannot find any service with service name '${rawFilter}'.`,
                source: 'special',
                aiGenerated: false,
                exitCode: 1
            };
        }

        return {
            output: this.formatPowerShellTable(items, [
                { key: 'Status', header: 'Status' },
                { key: 'Name', header: 'Name' },
                { key: 'DisplayName', header: 'DisplayName' }
            ]),
            source: 'special',
            aiGenerated: false,
            exitCode: 0
        };
    }

    handlePowerShellGetProcess(args) {
        const parsed = this.parsePowerShellArguments(args);
        let items = this.getMockProcessEntries();

        if (parsed.named.has('id')) {
            const ids = new Set(splitDelimitedValues(parsed.named.get('id')).map((value) => String(Number(value))));
            items = items.filter((item) => ids.has(String(item.Id)));
        } else {
            const rawFilter = parsed.named.get('name') || parsed.positional[0] || '';
            items = this.filterPowerShellItems(items, 'ProcessName', rawFilter);
            if (!items.length && rawFilter) {
                return {
                    output: `Get-Process: Cannot find a process with the name '${rawFilter}'. Verify the process name and call the cmdlet again.`,
                    source: 'special',
                    aiGenerated: false,
                    exitCode: 1
                };
            }
        }

        if (!items.length) {
            return {
                output: 'Get-Process: Cannot find a process with the specified criteria.',
                source: 'special',
                aiGenerated: false,
                exitCode: 1
            };
        }

        return {
            output: this.formatPowerShellTable(items, [
                { key: 'Handles', header: 'Handles', align: 'right' },
                { key: 'NPM(K)', header: 'NPM(K)', align: 'right' },
                { key: 'PM(K)', header: 'PM(K)', align: 'right' },
                { key: 'WS(K)', header: 'WS(K)', align: 'right' },
                { key: 'CPU(s)', header: 'CPU(s)', align: 'right' },
                { key: 'Id', header: 'Id', align: 'right' },
                { key: 'SI', header: 'SI', align: 'right' },
                { key: 'ProcessName', header: 'ProcessName' }
            ]),
            source: 'special',
            aiGenerated: false,
            exitCode: 0
        };
    }

    handlePowerShellGetLocalUser(sessionId, args) {
        const parsed = this.parsePowerShellArguments(args);
        const rawFilter = parsed.named.get('name') || parsed.positional[0] || '';
        const items = this.filterPowerShellItems(this.getMockLocalUserEntries(sessionId), 'Name', rawFilter);
        if (!items.length) {
            return {
                output: `Get-LocalUser: Cannot find local user '${rawFilter}'.`,
                source: 'special',
                aiGenerated: false,
                exitCode: 1
            };
        }

        return {
            output: this.formatPowerShellTable(items, [
                { key: 'Name', header: 'Name' },
                { key: 'Enabled', header: 'Enabled' },
                { key: 'Description', header: 'Description' }
            ]),
            source: 'special',
            aiGenerated: false,
            exitCode: 0
        };
    }

    handlePowerShellGetItemProperty(sessionId, args) {
        const parsed = this.parsePowerShellArguments(args);
        const targetPath = parsed.named.get('path') || parsed.named.get('literalpath') || parsed.positional.join(' ') || '';
        if (!targetPath) {
            return {
                output: 'Get-ItemProperty: Missing an argument for parameter Path.',
                source: 'special',
                aiGenerated: false,
                exitCode: 1
            };
        }

        let item = null;
        if (/^(HKLM:|HKCU:|Registry::|HKEY_)/i.test(targetPath)) {
            item = this.buildPowerShellRegistryItem(targetPath);
            if (!item) {
                return {
                    output: `Get-ItemProperty: Cannot find path '${targetPath}' because it does not exist.`,
                    source: 'special',
                    aiGenerated: false,
                    exitCode: 1
                };
            }
        } else {
            const fileItem = this.buildPowerShellFileItem(sessionId, targetPath);
            if (!fileItem.success) {
                return {
                    output: `Get-ItemProperty: Cannot find path '${targetPath}' because it does not exist.`,
                    source: 'special',
                    aiGenerated: false,
                    exitCode: 1
                };
            }
            item = fileItem.item;
        }

        const requestedNames = splitDelimitedValues(parsed.named.get('name'));
        const propertyOrder = requestedNames.length > 0
            ? [...requestedNames.filter((key) => item[key] !== undefined), 'PSPath', 'PSParentPath', 'PSChildName', 'PSDrive', 'PSProvider']
            : Object.keys(item);

        return {
            output: this.formatPowerShellList([item], propertyOrder),
            source: 'special',
            aiGenerated: false,
            exitCode: 0
        };
    }

    handlePowerShellScript(sessionId, script) {
        const segments = this.splitCommandLine(script);
        if (!segments.length) {
            return null;
        }

        const tokens = this.tokenize(segments[0].cmd);
        if (!tokens.length) {
            return null;
        }

        const command = tokens[0].toLowerCase();
        const args = tokens.slice(1);
        switch (command) {
            case 'whoami':
                return this.handleWhoAmI(sessionId, []);
            case 'get-location':
            case 'pwd':
                return { output: this.fs.getCurrentDir(sessionId), source: 'special', aiGenerated: false, exitCode: 0 };
            case 'get-childitem':
            case 'dir':
            case 'ls':
                return this.handleDirCommand(sessionId, args.filter((arg) => !arg.startsWith('-')).slice(0, 1));
            case 'get-service':
            case 'gsv':
                return this.handlePowerShellGetService(args);
            case 'get-process':
            case 'gps':
            case 'ps':
                return this.handlePowerShellGetProcess(args);
            case 'get-localuser':
                return this.handlePowerShellGetLocalUser(sessionId, args);
            case 'get-itemproperty':
            case 'gp':
                return this.handlePowerShellGetItemProperty(sessionId, args);
            default:
                return null;
        }
    }

    async handlePowerShell(sessionId, args, commandText) {
        const commandIndex = args.findIndex((arg) => ['-command', '-c'].includes(arg.toLowerCase()));
        const encodedIndex = args.findIndex((arg) => ['-encodedcommand', '-enc'].includes(arg.toLowerCase()));
        const decodedScript = encodedIndex >= 0 && args[encodedIndex + 1]
            ? decodePowerShellEncodedCommand(args[encodedIndex + 1])
            : '';
        if ((commandIndex >= 0 && args[commandIndex + 1]) || decodedScript) {
            if (this.ai.isEnabled()) {
                const aiResult = await this.generateAiOutput(sessionId, commandText, 'powershell.exe');
                if (aiResult !== null) {
                    return { output: aiResult, source: 'ai', aiGenerated: true, exitCode: 0 };
                }
            }

            const script = decodedScript || args.slice(commandIndex + 1).join(' ');
            const powerShellResult = this.handlePowerShellScript(sessionId, script);
            if (powerShellResult) {
                return powerShellResult;
            }
        }

        return {
            output: [
                'Windows PowerShell',
                'Copyright (C) Microsoft Corporation. All rights reserved.'
            ].join('\n'),
            source: 'special',
            aiGenerated: false,
            exitCode: 0
        };
    }

    async handleCmdShell(sessionId, args) {
        if (args.length === 0) {
            return { output: '', source: 'special', aiGenerated: false, exitCode: 0 };
        }

        const switchArg = args[0].toLowerCase();
        if ((switchArg === '/c' || switchArg === '/k') && args.length > 1) {
            return this.executeSingle(sessionId, args.slice(1).join(' '));
        }

        return { output: '', source: 'special', aiGenerated: false, exitCode: 0 };
    }

    handleCurl(sessionId, args) {
        const url = args.find((arg) => /^https?:\/\//i.test(arg));
        if (!url) {
            return { output: "curl: try 'curl --help' or 'curl --manual' for more information", source: 'special', aiGenerated: false, exitCode: 2 };
        }

        let outputPath = null;
        const lowerArgs = args.map((arg) => arg.toLowerCase());
        const outputIndex = lowerArgs.findIndex((arg) => arg === '-o' || arg === '--output');
        if (outputIndex >= 0 && args[outputIndex + 1]) {
            outputPath = args[outputIndex + 1];
        } else if (lowerArgs.includes('-o')) {
            outputPath = basenameFromUrl(url);
        }

        if (outputPath) {
            const written = this.fs.writeFile(sessionId, outputPath, `Downloaded from ${url}\n`, { append: false });
            if (!written.success) {
                return { output: written.error, source: 'special', aiGenerated: false, exitCode: 1 };
            }
            return {
                output: [
                    '  % Total    % Received % Xferd  Average Speed   Time    Time     Time  Current',
                    '                                 Dload  Upload   Total   Spent    Left  Speed',
                    '',
                    '100   512  100   512    0     0   2560      0 --:--:-- --:--:-- --:--:--  2572'
                ].join('\n'),
                source: 'special',
                aiGenerated: false,
                exitCode: 0
            };
        }

        return {
            output: [
                '<html>',
                '<head><title>IIS Windows Server</title></head>',
                '<body><h1>It works</h1></body>',
                '</html>'
            ].join('\n'),
            source: 'special',
            aiGenerated: false,
            exitCode: 0
        };
    }

    handleCertutil(sessionId, args) {
        const url = args.find((arg) => /^https?:\/\//i.test(arg));
        const outputPath = args[args.length - 1] && !args[args.length - 1].startsWith('-') ? args[args.length - 1] : null;

        if (url && outputPath && outputPath !== url) {
            const written = this.fs.writeFile(sessionId, outputPath, `Downloaded from ${url}\n`, { append: false });
            if (!written.success) {
                return { output: written.error, source: 'special', aiGenerated: false, exitCode: 1 };
            }
        }

        return {
            output: ['****  Online  ****', 'CertUtil: -URLCache command completed successfully.'].join('\n'),
            source: 'special',
            aiGenerated: false,
            exitCode: 0
        };
    }

    normalizeCommandText(commandText) {
        const trimmed = String(commandText || '').trim();
        if (/^cd\.\.$/i.test(trimmed)) {
            return 'cd ..';
        }
        if (/^cd\\/i.test(trimmed)) {
            return `cd ${trimmed.slice(2)}`;
        }
        if (/^echo\.$/i.test(trimmed)) {
            return 'echo ';
        }
        return trimmed;
    }

    extractOutputRedirection(commandText) {
        let quote = null;
        for (let index = commandText.length - 1; index >= 0; index -= 1) {
            const char = commandText[index];
            if (quote) {
                if (char === quote) {
                    quote = null;
                }
                continue;
            }
            if (char === '"' || char === '\'') {
                quote = char;
                continue;
            }
            if (char !== '>') {
                continue;
            }
            if (index > 0 && /\d/.test(commandText[index - 1])) {
                continue;
            }

            const append = commandText[index - 1] === '>';
            const operatorStart = append ? index - 1 : index;
            const left = commandText.slice(0, operatorStart).trim();
            const right = commandText.slice(index + 1).trim();
            if (!left || !right) {
                return null;
            }

            return {
                command: left,
                target: right.replace(/^['"]|['"]$/g, ''),
                append
            };
        }
        return null;
    }

    tokenize(command) {
        const tokens = [];
        let current = '';
        let quote = null;
        for (const char of String(command || '')) {
            if (quote) {
                if (char === quote) {
                    quote = null;
                } else {
                    current += char;
                }
                continue;
            }
            if (char === '"' || char === '\'') {
                quote = char;
                continue;
            }
            if (/\s/.test(char)) {
                if (current) {
                    tokens.push(current);
                    current = '';
                }
                continue;
            }
            current += char;
        }

        if (current) {
            tokens.push(current);
        }
        return tokens;
    }

    splitCommandLine(commandLine) {
        const segments = [];
        let current = '';
        let quote = null;
        const str = String(commandLine || '');

        for (let index = 0; index < str.length; index += 1) {
            const char = str[index];
            if (quote) {
                current += char;
                if (char === quote) {
                    quote = null;
                }
                continue;
            }
            if (char === '"' || char === '\'') {
                quote = char;
                current += char;
                continue;
            }
            if (char === '&' && str[index + 1] === '&') {
                if (current.trim()) {
                    segments.push({ cmd: current.trim(), joiner: '&&' });
                }
                current = '';
                index += 1;
                continue;
            }
            if (char === '|' && str[index + 1] === '|') {
                if (current.trim()) {
                    segments.push({ cmd: current.trim(), joiner: '||' });
                }
                current = '';
                index += 1;
                continue;
            }
            if (char === '&') {
                if (current.trim()) {
                    segments.push({ cmd: current.trim(), joiner: '&' });
                }
                current = '';
                continue;
            }
            if (char === '|') {
                if (current.trim()) {
                    segments.push({ cmd: current.trim(), joiner: '|' });
                }
                current = '';
                continue;
            }
            if (char === ';') {
                if (current.trim()) {
                    segments.push({ cmd: current.trim(), joiner: ';' });
                }
                current = '';
                continue;
            }
            current += char;
        }

        if (current.trim()) {
            segments.push({ cmd: current.trim(), joiner: null });
        }

        return segments.length ? segments : [{ cmd: commandLine, joiner: null }];
    }

    logFilesystem(sessionId, operation, target, success, error) {
        if (this.logger && typeof this.logger.logFilesystem === 'function') {
            this.logger.logFilesystem(sessionId, operation, target, success, error);
        }
    }

    recordHistory(sessionId, command) {
        if (!this.commandHistory.has(sessionId)) {
            this.commandHistory.set(sessionId, []);
        }
        const history = this.commandHistory.get(sessionId);
        history.push(command);
        if (history.length > 200) {
            history.shift();
        }
    }

    cleanupSession(sessionId) {
        this.commandHistory.delete(sessionId);
        this.sessionEnvironments.delete(sessionId);
    }
}

module.exports = CommandHandler;