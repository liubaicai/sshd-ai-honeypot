const fs = require('fs');
const path = require('path');

const DEFAULT_TEMPLATE = require('../vfs.template.json');
const {
    WINDOWS_PROFILE,
    normalizeWindowsUsername,
    resolveWindowsAccountName,
    getUserProfilePath,
    getDriveMetadata
} = require('./windows-profile');

function now() {
    return Date.now();
}

function deepClone(value) {
    return JSON.parse(JSON.stringify(value));
}

function wildcardToRegExp(pattern) {
    const escaped = String(pattern || '*').replace(/[.+^${}()|[\]\\]/g, '\\$&');
    const wildcard = escaped.replace(/\*/g, '.*').replace(/\?/g, '.');
    return new RegExp(`^${wildcard}$`, 'i');
}

function compareNames(a, b) {
    return String(a).localeCompare(String(b), undefined, { sensitivity: 'base' });
}

function formatDirTimestamp(ts) {
    const date = new Date(ts || now());
    const month = String(date.getMonth() + 1).padStart(2, '0');
    const day = String(date.getDate()).padStart(2, '0');
    const year = String(date.getFullYear()).padStart(4, '0');
    const rawHours = date.getHours();
    const hours12 = rawHours % 12 || 12;
    const minutes = String(date.getMinutes()).padStart(2, '0');
    const meridiem = rawHours >= 12 ? 'PM' : 'AM';
    return `${month}/${day}/${year}  ${String(hours12).padStart(2, ' ')}:${minutes} ${meridiem}`;
}

function formatNumber(value) {
    return Number(value || 0).toLocaleString('en-US');
}

class VirtualFileSystem {
    constructor(config = {}, logger = null) {
        this.logger = logger;
        this.config = config.vfs || {};
        this.sessions = new Map();
        this.templateFile = this.config.templateFile || './vfs.template.json';
        this.baseTemplate = this.loadTemplate();
    }

    logInfo(message, meta = {}) {
        if (this.logger && typeof this.logger.info === 'function') {
            this.logger.info(message, meta);
        }
    }

    logWarn(message, meta = {}) {
        if (this.logger && typeof this.logger.warn === 'function') {
            this.logger.warn(message, meta);
        }
    }

    loadTemplate() {
        const templatePath = path.isAbsolute(this.templateFile)
            ? this.templateFile
            : path.resolve(process.cwd(), this.templateFile);

        try {
            const raw = fs.readFileSync(templatePath, 'utf8');
            const parsed = JSON.parse(raw);
            const rootNode = parsed.root || parsed;
            const sanitized = this.sanitizeNode(rootNode, true);
            this.logInfo('虚拟文件系统模板加载成功', { templatePath });
            return sanitized;
        } catch (error) {
            this.logInfo('未找到 vfs.template.json，使用内置默认模板', {
                templatePath,
                error: error.message
            });
            try {
                fs.writeFileSync(templatePath, JSON.stringify(DEFAULT_TEMPLATE, null, 2), 'utf8');
                this.logInfo('已将默认模板写入 vfs.template.json，下次启动将直接读取该文件', { templatePath });
            } catch (writeError) {
                this.logWarn('默认模板写入失败（只读环境？）', { templatePath, error: writeError.message });
            }
            const rootNode = DEFAULT_TEMPLATE.root || DEFAULT_TEMPLATE;
            return this.sanitizeNode(rootNode, true);
        }
    }

    sanitizeNode(node, isRoot = false) {
        const fallbackType = isRoot ? 'directory' : 'file';
        const type = node && (node.type === 'directory' || node.type === 'file') ? node.type : fallbackType;

        if (type === 'directory') {
            const children = {};
            const rawChildren = node?.children && typeof node.children === 'object' ? node.children : {};
            for (const [name, childNode] of Object.entries(rawChildren)) {
                children[name] = this.sanitizeNode(childNode, false);
            }
            return {
                type: 'directory',
                owner: String(node?.owner || 'SYSTEM'),
                mode: String(node?.mode || '0755'),
                hidden: Boolean(node?.hidden),
                system: Boolean(node?.system),
                readonly: Boolean(node?.readonly),
                archive: node?.archive !== false,
                label: String(node?.label || ''),
                serial: String(node?.serial || ''),
                totalBytes: Number(node?.totalBytes || 0),
                mtime: now(),
                children
            };
        }

        return {
            type: 'file',
            owner: String(node?.owner || WINDOWS_PROFILE.defaultUser),
            mode: String(node?.mode || '0644'),
            hidden: Boolean(node?.hidden),
            system: Boolean(node?.system),
            readonly: Boolean(node?.readonly),
            archive: node?.archive !== false,
            mtime: now(),
            content: String(node?.content || '')
        };
    }

    buildFallbackTemplate() {
        const driveC = getDriveMetadata('C');
        return {
            type: 'directory',
            owner: 'SYSTEM',
            children: {
                C: {
                    type: 'directory',
                    owner: 'SYSTEM',
                    label: driveC.label,
                    serial: driveC.serial,
                    totalBytes: driveC.totalBytes,
                    children: {
                        Users: {
                            type: 'directory',
                            owner: 'SYSTEM',
                            children: {
                                '{{username}}': {
                                    type: 'directory',
                                    owner: '{{username}}',
                                    children: {
                                        Desktop: { type: 'directory', owner: '{{username}}', children: {} },
                                        Documents: {
                                            type: 'directory',
                                            owner: '{{username}}',
                                            children: {
                                                'notes.txt': {
                                                    type: 'file',
                                                    owner: '{{username}}',
                                                    content: 'Windows Server 2022 administrative notes\n'
                                                }
                                            }
                                        }
                                    }
                                }
                            }
                        },
                        Windows: {
                            type: 'directory',
                            owner: 'SYSTEM',
                            system: true,
                            children: {
                                System32: {
                                    type: 'directory',
                                    owner: 'SYSTEM',
                                    system: true,
                                    children: {
                                        'cmd.exe': { type: 'file', owner: 'SYSTEM', readonly: true, content: 'MZ binary\n' }
                                    }
                                }
                            }
                        }
                    }
                }
            }
        };
    }

    replaceTemplateTokens(text, variables) {
        let result = String(text ?? '');
        for (const [key, value] of Object.entries(variables)) {
            result = result.split(`{{${key}}}`).join(String(value));
        }
        return result;
    }

    renderNode(node, variables) {
        const rendered = deepClone(node);
        rendered.owner = this.replaceTemplateTokens(rendered.owner, variables);
        rendered.mode = this.replaceTemplateTokens(rendered.mode, variables);
        rendered.label = this.replaceTemplateTokens(rendered.label, variables);
        rendered.serial = this.replaceTemplateTokens(rendered.serial, variables);
        rendered.mtime = now();

        if (rendered.type === 'file') {
            rendered.content = this.replaceTemplateTokens(rendered.content, variables);
            return rendered;
        }

        const nextChildren = {};
        for (const [name, child] of Object.entries(rendered.children || {})) {
            const replacedName = this.replaceTemplateTokens(name, variables);
            nextChildren[replacedName] = this.renderNode(child, variables);
        }
        rendered.children = nextChildren;
        return rendered;
    }

    findFirstUserHome(tree, username) {
        const preferred = `/C/Users/${username}`;
        if (this.getNodeByPathFromTree(tree, preferred)) {
            return preferred;
        }

        const usersRoot = this.getNodeByPathFromTree(tree, '/C/Users');
        if (usersRoot && usersRoot.type === 'directory') {
            const firstChild = Object.keys(usersRoot.children || {}).sort(compareNames)[0];
            if (firstChild) {
                return `/C/Users/${firstChild}`;
            }
        }

        return '/C';
    }

    initSession(sessionId, username = WINDOWS_PROFILE.defaultUser) {
        const safeUser = resolveWindowsAccountName(username);
        const variables = {
            username: safeUser,
            computername: WINDOWS_PROFILE.computerName,
            userprofile: getUserProfilePath(safeUser),
            domain: WINDOWS_PROFILE.domain,
            systemroot: WINDOWS_PROFILE.systemRoot
        };
        const template = this.baseTemplate || this.buildFallbackTemplate();
        const tree = this.renderNode(template, variables);
        const homeDir = this.findFirstUserHome(tree, safeUser);

        this.sessions.set(sessionId, {
            username: safeUser,
            homeDir,
            cwd: homeDir,
            tree
        });
    }

    getSession(sessionId) {
        if (!this.sessions.has(sessionId)) {
            this.initSession(sessionId, WINDOWS_PROFILE.defaultUser);
        }
        return this.sessions.get(sessionId);
    }

    getDriveLetterFromInternal(fullPath) {
        const parts = path.posix.normalize(fullPath || '/C').split('/').filter(Boolean);
        return (parts[0] || 'C').toUpperCase();
    }

    displayPathToInternal(displayPath) {
        const normalized = String(displayPath || '').split('/').join('\\');
        const match = /^([A-Za-z]):(?:\\(.*))?$/.exec(normalized);
        if (!match) {
            return path.posix.normalize(normalized.split('\\').join('/'));
        }

        const drive = match[1].toUpperCase();
        const rest = match[2] ? match[2].split('\\').filter(Boolean).join('/') : '';
        return rest ? `/${drive}/${rest}` : `/${drive}`;
    }

    toDisplayPath(fullPath) {
        const normalized = path.posix.normalize(fullPath || '/C');
        const parts = normalized.split('/').filter(Boolean);
        if (parts.length === 0) {
            return 'C:\\';
        }

        const drive = parts[0].toUpperCase();
        const rest = parts.slice(1).join('\\');
        return rest ? `${drive}:\\${rest}` : `${drive}:\\`;
    }

    joinDisplayPath(basePath, childName) {
        return basePath.endsWith('\\') ? `${basePath}${childName}` : `${basePath}\\${childName}`;
    }

    resolvePath(session, targetPath = '.') {
        let raw = String(targetPath ?? '.').trim();
        if (!raw || raw === '.') {
            return session.cwd;
        }

        if ((raw.startsWith('"') && raw.endsWith('"')) || (raw.startsWith('\'') && raw.endsWith('\''))) {
            raw = raw.slice(1, -1);
        }

        if (raw === '~') {
            return session.homeDir;
        }
        if (raw.startsWith('~/') || raw.startsWith('~\\')) {
            raw = `${this.toDisplayPath(session.homeDir)}\\${raw.substring(2)}`;
        }

        raw = raw
            .replace(/%USERPROFILE%/ig, this.toDisplayPath(session.homeDir))
            .replace(/%SYSTEMROOT%/ig, WINDOWS_PROFILE.systemRoot)
            .replace(/%WINDIR%/ig, WINDOWS_PROFILE.systemRoot);

        if (raw === '/' || raw === '\\') {
            return `/${this.getDriveLetterFromInternal(session.cwd)}`;
        }

        if (raw.startsWith('/')) {
            if (/^\/[A-Za-z](\/|$)/.test(raw)) {
                return path.posix.normalize(raw);
            }
            return path.posix.normalize(`/${this.getDriveLetterFromInternal(session.cwd)}/${raw.replace(/^\/+/, '')}`);
        }

        const windowsPath = raw.split('/').join('\\');
        if (/^[A-Za-z]:$/.test(windowsPath)) {
            return `/${windowsPath.charAt(0).toUpperCase()}`;
        }
        if (/^[A-Za-z]:\\/.test(windowsPath)) {
            return this.displayPathToInternal(windowsPath);
        }
        if (windowsPath.startsWith('\\')) {
            const drive = this.getDriveLetterFromInternal(session.cwd);
            return this.displayPathToInternal(`${drive}:${windowsPath}`);
        }

        return path.posix.normalize(path.posix.join(session.cwd, windowsPath.split('\\').join('/')));
    }

    getNodeByPathFromTree(tree, fullPath) {
        if (fullPath === '/' || fullPath === '') {
            return tree;
        }

        const parts = path.posix.normalize(fullPath).split('/').filter(Boolean);
        let current = tree;

        for (const part of parts) {
            if (current.type !== 'directory' || !current.children || !current.children[part]) {
                return null;
            }
            current = current.children[part];
        }

        return current;
    }

    getNodeByPath(session, fullPath) {
        return this.getNodeByPathFromTree(session.tree, fullPath);
    }

    getParentAndName(session, fullPath) {
        const normalized = path.posix.normalize(fullPath);
        const parts = normalized.split('/').filter(Boolean);
        if (parts.length <= 1) {
            return { parent: null, name: parts[0] || '' };
        }

        return {
            parent: this.getNodeByPath(session, path.posix.dirname(normalized)),
            name: path.posix.basename(normalized)
        };
    }

    containsWildcard(targetPath) {
        return /[*?]/.test(String(targetPath || ''));
    }

    splitPatternTarget(targetPath) {
        const normalized = String(targetPath || '.').trim().split('\\').join('/');
        const lastSlash = normalized.lastIndexOf('/');
        if (lastSlash < 0) {
            return { parentInput: '.', pattern: normalized };
        }

        return {
            parentInput: normalized.slice(0, lastSlash) || '.',
            pattern: normalized.slice(lastSlash + 1) || '*'
        };
    }

    getCurrentDir(sessionId) {
        return this.toDisplayPath(this.getSession(sessionId).cwd);
    }

    getCurrentUser(sessionId) {
        return this.getSession(sessionId).username;
    }

    getUserProfile(sessionId) {
        return this.toDisplayPath(this.getSession(sessionId).homeDir);
    }

    setCurrentDir(sessionId, dir) {
        this.getSession(sessionId).cwd = dir;
    }

    calculateNodeSize(node) {
        if (!node) {
            return 0;
        }
        if (node.type === 'file') {
            return Buffer.byteLength(node.content || '', 'utf8');
        }

        return Object.values(node.children || {}).reduce((sum, child) => sum + this.calculateNodeSize(child), 0);
    }

    getDriveInfo(session, fullPath) {
        const drive = this.getDriveLetterFromInternal(fullPath);
        const driveNode = this.getNodeByPath(session, `/${drive}`);
        const metadata = getDriveMetadata(drive);
        const totalBytes = Number(driveNode?.totalBytes || metadata.totalBytes || 0);
        const usedBytes = this.calculateNodeSize(driveNode);
        return {
            drive,
            label: driveNode?.label || metadata.label,
            serial: driveNode?.serial || metadata.serial,
            totalBytes,
            usedBytes,
            freeBytes: Math.max(0, totalBytes - usedBytes)
        };
    }

    enumerateDirectoryEntries(session, directoryFullPath, options = {}) {
        const directoryNode = this.getNodeByPath(session, directoryFullPath);
        if (!directoryNode || directoryNode.type !== 'directory') {
            return { success: false, error: 'The system cannot find the path specified.' };
        }

        const matcher = options.pattern ? wildcardToRegExp(options.pattern) : null;
        const entries = [];
        const names = Object.keys(directoryNode.children || {}).sort(compareNames);

        for (const name of names) {
            const child = directoryNode.children[name];
            if (!options.showHidden && child.hidden) {
                continue;
            }
            if (options.directoriesOnly && child.type !== 'directory') {
                continue;
            }
            if (options.filesOnly && child.type !== 'file') {
                continue;
            }
            if (matcher && !matcher.test(name)) {
                continue;
            }

            entries.push({
                name,
                node: child,
                fullPath: path.posix.join(directoryFullPath, name),
                displayPath: this.joinDisplayPath(this.toDisplayPath(directoryFullPath), name)
            });
        }

        return { success: true, node: directoryNode, entries };
    }

    formatDirectoryEntries(directoryFullPath, entries, driveInfo, options = {}) {
        if (options.bare) {
            return entries
                .map((entry) => (options.recursive ? entry.displayPath : entry.name))
                .join('\n');
        }

        if (entries.length === 0 && options.pattern) {
            return 'File Not Found';
        }

        const lines = [
            ` Volume in drive ${driveInfo.drive} is ${driveInfo.label}`,
            ` Volume Serial Number is ${driveInfo.serial}`,
            '',
            ` Directory of ${this.toDisplayPath(directoryFullPath)}`,
            ''
        ];

        let fileCount = 0;
        let dirCount = 0;
        let fileBytes = 0;

        for (const entry of entries) {
            if (entry.node.type === 'directory') {
                dirCount += 1;
            } else {
                fileCount += 1;
                fileBytes += this.calculateNodeSize(entry.node);
            }

            const sizeText = entry.node.type === 'directory'
                ? '<DIR>'.padStart(14, ' ')
                : formatNumber(this.calculateNodeSize(entry.node)).padStart(14, ' ');
            lines.push(`${formatDirTimestamp(entry.node.mtime)}    ${sizeText} ${entry.name}`);
        }

        lines.push(`${String(fileCount).padStart(16, ' ')} File(s) ${formatNumber(fileBytes).padStart(20, ' ')} bytes`);
        lines.push(`${String(dirCount).padStart(16, ' ')} Dir(s) ${formatNumber(driveInfo.freeBytes).padStart(20, ' ')} bytes free`);
        return lines.join('\n');
    }

    buildRecursiveDirectoryOutput(session, startPath, options = {}) {
        const sections = [];

        const walk = (directoryFullPath) => {
            const listed = this.enumerateDirectoryEntries(session, directoryFullPath, {
                showHidden: options.showHidden,
                directoriesOnly: options.directoriesOnly,
                filesOnly: options.filesOnly,
                pattern: options.pattern
            });
            if (!listed.success) {
                return;
            }

            if (options.bare) {
                for (const entry of listed.entries) {
                    sections.push(entry.displayPath);
                }
            } else {
                sections.push(this.formatDirectoryEntries(directoryFullPath, listed.entries, this.getDriveInfo(session, directoryFullPath), options));
            }

            const childDirs = this.enumerateDirectoryEntries(session, directoryFullPath, {
                showHidden: options.showHidden,
                directoriesOnly: true
            });
            if (!childDirs.success) {
                return;
            }

            for (const child of childDirs.entries) {
                walk(child.fullPath);
            }
        };

        walk(startPath);
        return sections.filter(Boolean).join(options.bare ? '\n' : '\n\n');
    }

    resolveListingTarget(session, targetPath = '.') {
        if (this.containsWildcard(targetPath)) {
            const { parentInput, pattern } = this.splitPatternTarget(targetPath);
            const parentFullPath = this.resolvePath(session, parentInput);
            const node = this.getNodeByPath(session, parentFullPath);
            if (!node || node.type !== 'directory') {
                return { success: false, error: 'The system cannot find the path specified.' };
            }
            return {
                success: true,
                type: 'directory',
                fullPath: parentFullPath,
                node,
                pattern
            };
        }

        const fullPath = this.resolvePath(session, targetPath);
        const node = this.getNodeByPath(session, fullPath);
        if (!node) {
            return { success: false, error: 'The system cannot find the path specified.' };
        }

        return {
            success: true,
            type: node.type,
            fullPath,
            node,
            name: path.posix.basename(fullPath)
        };
    }

    listDirectory(sessionId, targetPath = '.', options = {}) {
        const session = this.getSession(sessionId);
        const target = this.resolveListingTarget(session, targetPath);
        if (!target.success) {
            return { success: false, error: target.error };
        }

        if (target.type === 'file') {
            const entry = {
                name: target.name,
                node: target.node,
                fullPath: target.fullPath,
                displayPath: this.toDisplayPath(target.fullPath)
            };
            const directoryPath = path.posix.dirname(target.fullPath);
            return {
                success: true,
                items: [entry.name],
                entries: [entry],
                output: this.formatDirectoryEntries(directoryPath, [entry], this.getDriveInfo(session, directoryPath), options)
            };
        }

        if (options.recursive) {
            const listed = this.enumerateDirectoryEntries(session, target.fullPath, {
                showHidden: options.showHidden,
                directoriesOnly: options.directoriesOnly,
                filesOnly: options.filesOnly,
                pattern: target.pattern || options.pattern || null
            });
            return {
                success: true,
                items: listed.success ? listed.entries.map((entry) => entry.name) : [],
                entries: listed.success ? listed.entries : [],
                output: this.buildRecursiveDirectoryOutput(session, target.fullPath, {
                    ...options,
                    pattern: target.pattern || options.pattern || null
                })
            };
        }

        const listed = this.enumerateDirectoryEntries(session, target.fullPath, {
            showHidden: options.showHidden,
            directoriesOnly: options.directoriesOnly,
            filesOnly: options.filesOnly,
            pattern: target.pattern || options.pattern || null
        });
        if (!listed.success) {
            return listed;
        }

        return {
            success: true,
            items: listed.entries.map((entry) => entry.name),
            entries: listed.entries,
            output: this.formatDirectoryEntries(target.fullPath, listed.entries, this.getDriveInfo(session, target.fullPath), {
                ...options,
                pattern: target.pattern || options.pattern || null
            })
        };
    }

    changeDirectory(sessionId, targetPath = '.') {
        const session = this.getSession(sessionId);
        const fullPath = this.resolvePath(session, targetPath);
        const node = this.getNodeByPath(session, fullPath);

        if (!node) {
            return { success: false, error: 'The system cannot find the path specified.' };
        }
        if (node.type !== 'directory') {
            return { success: false, error: 'The directory name is invalid.' };
        }

        session.cwd = fullPath;
        return { success: true, newDir: this.toDisplayPath(fullPath) };
    }

    readFile(sessionId, filePath) {
        const session = this.getSession(sessionId);
        const fullPath = this.resolvePath(session, filePath);
        const node = this.getNodeByPath(session, fullPath);

        if (!node) {
            return { success: false, error: 'The system cannot find the file specified.' };
        }
        if (node.type !== 'file') {
            return { success: false, error: 'Access is denied.' };
        }
        return { success: true, content: node.content || '', fullPath };
    }

    statPath(sessionId, targetPath = '.') {
        const session = this.getSession(sessionId);
        const fullPath = this.resolvePath(session, targetPath);
        const node = this.getNodeByPath(session, fullPath);
        if (!node) {
            return { success: false, error: 'The system cannot find the path specified.' };
        }

        const size = node.type === 'file' ? Buffer.byteLength(node.content || '', 'utf8') : 0;
        const baseMode = parseInt(String(node.mode || (node.type === 'directory' ? '0755' : '0644')), 8);
        const fileTypeBits = node.type === 'directory' ? 0o040000 : 0o100000;
        return {
            success: true,
            fullPath,
            displayPath: this.toDisplayPath(fullPath),
            node,
            stats: {
                mode: fileTypeBits | baseMode,
                uid: 1000,
                gid: 1000,
                size,
                atime: Math.floor((node.mtime || now()) / 1000),
                mtime: Math.floor((node.mtime || now()) / 1000)
            }
        };
    }

    writeFile(sessionId, filePath, content = '', options = {}) {
        const session = this.getSession(sessionId);
        const { append = false } = options;
        const fullPath = this.resolvePath(session, filePath);
        const existingNode = this.getNodeByPath(session, fullPath);

        if (existingNode) {
            if (existingNode.type !== 'file' || existingNode.readonly) {
                return { success: false, error: 'Access is denied.' };
            }
            existingNode.content = append ? `${existingNode.content || ''}${String(content)}` : String(content);
            existingNode.mtime = now();
            return { success: true, fullPath };
        }

        const { parent, name } = this.getParentAndName(session, fullPath);
        if (!parent || parent.type !== 'directory') {
            return { success: false, error: 'The system cannot find the path specified.' };
        }

        parent.children[name] = {
            type: 'file',
            owner: session.username,
            mode: '0644',
            hidden: false,
            system: false,
            readonly: false,
            archive: true,
            mtime: now(),
            content: String(content)
        };
        parent.mtime = now();
        return { success: true, fullPath };
    }

    createFile(sessionId, filePath, content = '') {
        const session = this.getSession(sessionId);
        const fullPath = this.resolvePath(session, filePath);
        const existingNode = this.getNodeByPath(session, fullPath);

        if (existingNode) {
            if (existingNode.type === 'directory' || existingNode.readonly) {
                return { success: false, error: 'Access is denied.' };
            }
            existingNode.mtime = now();
            return { success: true, fullPath };
        }

        return this.writeFile(sessionId, filePath, content, { append: false });
    }

    createDirectory(sessionId, dirPath, options = {}) {
        const session = this.getSession(sessionId);
        const fullPath = this.resolvePath(session, dirPath);
        const { parents = false } = options;

        if (path.posix.normalize(fullPath).split('/').filter(Boolean).length <= 1) {
            return { success: true, fullPath };
        }

        if (!parents) {
            const existing = this.getNodeByPath(session, fullPath);
            if (existing) {
                return { success: false, error: `A subdirectory or file ${this.toDisplayPath(fullPath)} already exists.` };
            }

            const { parent, name } = this.getParentAndName(session, fullPath);
            if (!parent || parent.type !== 'directory') {
                return { success: false, error: 'The system cannot find the path specified.' };
            }

            parent.children[name] = {
                type: 'directory',
                owner: session.username,
                mode: '0755',
                hidden: false,
                system: false,
                readonly: false,
                archive: false,
                mtime: now(),
                children: {}
            };
            parent.mtime = now();
            return { success: true, fullPath };
        }

        const parts = path.posix.normalize(fullPath).split('/').filter(Boolean);
        let current = session.tree;
        for (const part of parts) {
            if (!current.children[part]) {
                current.children[part] = {
                    type: 'directory',
                    owner: session.username,
                    mode: '0755',
                    hidden: false,
                    system: false,
                    readonly: false,
                    archive: false,
                    mtime: now(),
                    children: {}
                };
                current.mtime = now();
            } else if (current.children[part].type !== 'directory') {
                return { success: false, error: 'The directory name is invalid.' };
            }
            current = current.children[part];
        }
        return { success: true, fullPath };
    }

    remove(sessionId, targetPath, options = {}) {
        const session = this.getSession(sessionId);
        const fullPath = this.resolvePath(session, targetPath);
        const { recursive = false, force = false } = options;

        if (path.posix.normalize(fullPath).split('/').filter(Boolean).length <= 1) {
            return { success: false, error: 'Access is denied.' };
        }

        const { parent, name } = this.getParentAndName(session, fullPath);
        if (!parent || !parent.children || !parent.children[name]) {
            if (force) {
                return { success: true };
            }
            return { success: false, error: 'The system cannot find the file specified.' };
        }

        const node = parent.children[name];
        if (node.readonly && !force) {
            return { success: false, error: 'Access is denied.' };
        }
        if (node.type === 'directory' && !recursive && Object.keys(node.children || {}).length > 0) {
            return { success: false, error: 'The directory is not empty.' };
        }

        delete parent.children[name];
        parent.mtime = now();
        return { success: true };
    }

    copy(sessionId, sourcePath, targetPath, options = {}) {
        const session = this.getSession(sessionId);
        const sourceFullPath = this.resolvePath(session, sourcePath);
        const targetFullPath = this.resolvePath(session, targetPath);
        const { recursive = false } = options;

        const sourceNode = this.getNodeByPath(session, sourceFullPath);
        if (!sourceNode) {
            return { success: false, error: 'The system cannot find the file specified.' };
        }
        if (sourceNode.type === 'directory' && !recursive) {
            return { success: false, error: 'The parameter is incorrect.' };
        }

        let destinationPath = targetFullPath;
        const existingTarget = this.getNodeByPath(session, targetFullPath);
        if (existingTarget && existingTarget.type === 'directory') {
            destinationPath = path.posix.join(targetFullPath, path.posix.basename(sourceFullPath));
        }

        const { parent, name } = this.getParentAndName(session, destinationPath);
        if (!parent || parent.type !== 'directory') {
            return { success: false, error: 'The system cannot find the path specified.' };
        }

        parent.children[name] = deepClone(sourceNode);
        parent.children[name].mtime = now();
        parent.mtime = now();
        return { success: true, fullPath: destinationPath };
    }

    move(sessionId, sourcePath, targetPath) {
        const copyResult = this.copy(sessionId, sourcePath, targetPath, { recursive: true });
        if (!copyResult.success) {
            return copyResult;
        }
        return this.remove(sessionId, sourcePath, { recursive: true, force: true });
    }

    find(sessionId, startPath = '.', options = {}) {
        const session = this.getSession(sessionId);
        const startFullPath = this.resolvePath(session, startPath);
        const startNode = this.getNodeByPath(session, startFullPath);
        if (!startNode) {
            return { success: false, error: 'The system cannot find the path specified.' };
        }

        const matcher = wildcardToRegExp(options.name || '*');
        const typeFilter = options.type || null;
        const results = [];

        const walk = (node, fullPath) => {
            const baseName = path.posix.basename(fullPath) || this.toDisplayPath(fullPath);
            const matchesType = !typeFilter ||
                (typeFilter === 'f' && node.type === 'file') ||
                (typeFilter === 'd' && node.type === 'directory');

            if (matchesType && matcher.test(baseName)) {
                results.push(this.toDisplayPath(fullPath));
            }

            if (node.type !== 'directory') {
                return;
            }

            const names = Object.keys(node.children || {}).sort(compareNames);
            for (const name of names) {
                walk(node.children[name], path.posix.join(fullPath, name));
            }
        };

        walk(startNode, startFullPath);
        return { success: true, items: results, output: results.join('\n') };
    }

    getPromptPath(sessionId) {
        return this.toDisplayPath(this.getSession(sessionId).cwd);
    }

    getSessionContext(sessionId) {
        const session = this.getSession(sessionId);
        const listingResult = this.listDirectory(sessionId, '.', { showHidden: false, bare: true });
        return {
            username: session.username,
            cwd: this.toDisplayPath(session.cwd),
            homeDir: this.toDisplayPath(session.homeDir),
            promptPath: this.getPromptPath(sessionId),
            currentDrive: `${this.getDriveLetterFromInternal(session.cwd)}:`,
            directoryListing: listingResult.success ? listingResult.items.slice(0, 60) : []
        };
    }

    cleanupSession(sessionId) {
        this.sessions.delete(sessionId);
    }
}

module.exports = VirtualFileSystem;