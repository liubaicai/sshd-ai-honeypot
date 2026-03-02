const fs = require('fs');
const path = require('path');

const DEFAULT_TEMPLATE = require('../vfs.template.json');

function now() {
    return Date.now();
}

function deepClone(value) {
    return JSON.parse(JSON.stringify(value));
}

function wildcardToRegExp(pattern) {
    const escaped = String(pattern || '*').replace(/[.+^${}()|[\]\\]/g, '\\$&');
    const wildcard = escaped.replace(/\*/g, '.*').replace(/\?/g, '.');
    return new RegExp(`^${wildcard}$`);
}

function permissionTriplet(digit) {
    const value = Number(digit) || 0;
    return [
        value & 4 ? 'r' : '-',
        value & 2 ? 'w' : '-',
        value & 1 ? 'x' : '-'
    ].join('');
}

function formatPermissions(node) {
    const mode = String(node.mode || (node.type === 'directory' ? '0755' : '0644')).slice(-3);
    const typeChar = node.type === 'directory' ? 'd' : '-';
    return `${typeChar}${mode.split('').map(permissionTriplet).join('')}`;
}

function formatTimestamp(ts) {
    const date = new Date(ts || now());
    const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
    const month = months[date.getMonth()];
    const day = String(date.getDate()).padStart(2, ' ');
    const hh = String(date.getHours()).padStart(2, '0');
    const mm = String(date.getMinutes()).padStart(2, '0');
    return `${month} ${day} ${hh}:${mm}`;
}

class VirtualFileSystem {
    constructor(config = {}, logger = null) {
        this.logger = logger;
        this.config = config.vfs || {};
        this.sessions = new Map();
        this.templateFile = this.config.templateFile || './vfs.template.json';
        this.baseTemplate = this.loadTemplate();
    }

    normalizeUsername(username) {
        const safe = String(username || 'user').replace(/[^a-zA-Z0-9._-]/g, '');
        return safe || 'user';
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
        const fallback = isRoot ? 'directory' : 'file';
        const type = node && (node.type === 'directory' || node.type === 'file') ? node.type : fallback;
        const owner = String(node?.owner || (type === 'directory' ? 'root' : 'user'));
        const group = String(node?.group || owner);
        const mode = String(node?.mode || (type === 'directory' ? '0755' : '0644'));

        if (type === 'directory') {
            const children = {};
            const rawChildren = node?.children && typeof node.children === 'object' ? node.children : {};
            for (const [name, childNode] of Object.entries(rawChildren)) {
                children[name] = this.sanitizeNode(childNode, false);
            }
            return { type: 'directory', owner, group, mode, mtime: now(), children };
        }

        return {
            type: 'file',
            owner,
            group,
            mode,
            mtime: now(),
            content: String(node?.content || '')
        };
    }

    buildFallbackTemplate() {
        return {
            type: 'directory',
            owner: 'root',
            group: 'root',
            mode: '0755',
            mtime: now(),
            children: {
                home: {
                    type: 'directory',
                    owner: 'root',
                    group: 'root',
                    mode: '0755',
                    mtime: now(),
                    children: {
                        '{{username}}': {
                            type: 'directory',
                            owner: '{{username}}',
                            group: '{{username}}',
                            mode: '0755',
                            mtime: now(),
                            children: {
                                '.bashrc': {
                                    type: 'file',
                                    owner: '{{username}}',
                                    group: '{{username}}',
                                    mode: '0644',
                                    mtime: now(),
                                    content: '# ~/.bashrc\nalias ll="ls -la"\n'
                                },
                                'readme.txt': {
                                    type: 'file',
                                    owner: '{{username}}',
                                    group: '{{username}}',
                                    mode: '0644',
                                    mtime: now(),
                                    content: 'Welcome {{username}}\n'
                                }
                            }
                        }
                    }
                },
                etc: {
                    type: 'directory',
                    owner: 'root',
                    group: 'root',
                    mode: '0755',
                    mtime: now(),
                    children: {
                        passwd: {
                            type: 'file',
                            owner: 'root',
                            group: 'root',
                            mode: '0644',
                            mtime: now(),
                            content: 'root:x:0:0:root:/root:/bin/bash\n{{username}}:x:1000:1000:User:/home/{{username}}:/bin/bash\n'
                        }
                    }
                },
                var: {
                    type: 'directory',
                    owner: 'root',
                    group: 'root',
                    mode: '0755',
                    mtime: now(),
                    children: { log: { type: 'directory', owner: 'root', group: 'root', mode: '0755', mtime: now(), children: {} } }
                },
                tmp: {
                    type: 'directory',
                    owner: 'root',
                    group: 'root',
                    mode: '1777',
                    mtime: now(),
                    children: {}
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
        rendered.group = this.replaceTemplateTokens(rendered.group, variables);
        rendered.mode = this.replaceTemplateTokens(rendered.mode, variables);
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
        const preferred = `/home/${username}`;
        if (this.getNodeByPathFromTree(tree, preferred)) {
            return preferred;
        }

        const home = this.getNodeByPathFromTree(tree, '/home');
        if (home && home.type === 'directory') {
            const firstChild = Object.keys(home.children || {})[0];
            if (firstChild) {
                return `/home/${firstChild}`;
            }
        }

        return '/';
    }

    initSession(sessionId, username = 'user') {
        const safeUser = this.normalizeUsername(username);
        const passwdUser = safeUser === 'root' ? 'ubuntu' : safeUser;
        const variables = {
            username: safeUser,
            passwd_user: passwdUser,
            hostname: 'honeypot',
            home: `/home/${safeUser}`
        };
        const tree = this.renderNode(this.baseTemplate, variables);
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
            this.initSession(sessionId, 'user');
        }
        return this.sessions.get(sessionId);
    }

    resolvePath(session, targetPath = '.') {
        let raw = targetPath;
        if (!raw || typeof raw !== 'string') {
            raw = '.';
        }

        if (raw === '~') {
            raw = session.homeDir;
        } else if (raw.startsWith('~/')) {
            raw = path.posix.join(session.homeDir, raw.substring(2));
        }

        const candidate = raw.startsWith('/')
            ? path.posix.normalize(raw)
            : path.posix.normalize(path.posix.join(session.cwd, raw));

        return candidate.startsWith('/') ? candidate : `/${candidate}`;
    }

    getNodeByPathFromTree(tree, fullPath) {
        if (fullPath === '/') {
            return tree;
        }

        const parts = fullPath.split('/').filter(Boolean);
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
        if (normalized === '/') {
            return { parent: null, name: '' };
        }

        return {
            parent: this.getNodeByPath(session, path.posix.dirname(normalized)),
            name: path.posix.basename(normalized)
        };
    }

    getCurrentDir(sessionId) {
        return this.getSession(sessionId).cwd;
    }

    getCurrentUser(sessionId) {
        return this.getSession(sessionId).username;
    }

    setCurrentDir(sessionId, dir) {
        const session = this.getSession(sessionId);
        session.cwd = dir;
    }

    formatLongEntry(name, node) {
        const perms = formatPermissions(node);
        const links = node.type === 'directory' ? 2 : 1;
        const owner = node.owner || 'user';
        const group = node.group || owner;
        const size = node.type === 'directory' ? 4096 : Buffer.byteLength(node.content || '', 'utf8');
        const timeText = formatTimestamp(node.mtime);
        return `${perms} ${String(links).padStart(2, ' ')} ${owner.padEnd(8, ' ')} ${group.padEnd(8, ' ')} ${String(size).padStart(8, ' ')} ${timeText} ${name}`;
    }

    listDirectory(sessionId, targetPath = '.', options = {}) {
        const session = this.getSession(sessionId);
        const fullPath = this.resolvePath(session, targetPath);
        const node = this.getNodeByPath(session, fullPath);

        if (!node) {
            return { success: false, error: `ls: cannot access '${targetPath}': No such file or directory` };
        }

        const showAll = Boolean(options.all);
        const showLong = Boolean(options.long);

        if (node.type === 'file') {
            const name = path.posix.basename(fullPath);
            if (showLong) {
                return { success: true, items: [name], output: this.formatLongEntry(name, node) };
            }
            return { success: true, items: [name], output: name };
        }

        const names = Object.keys(node.children || {}).sort((a, b) => a.localeCompare(b));
        let visibleNames = names.filter((name) => showAll || !name.startsWith('.'));

        if (showAll) {
            visibleNames = ['.', '..', ...visibleNames];
        }

        if (!showLong) {
            return { success: true, items: visibleNames, output: visibleNames.join('  ') };
        }

        const lines = visibleNames.map((name) => {
            if (name === '.') {
                return this.formatLongEntry('.', node);
            }
            if (name === '..') {
                const parentPath = path.posix.dirname(fullPath);
                const parentNode = this.getNodeByPath(session, parentPath) || node;
                return this.formatLongEntry('..', parentNode);
            }
            return this.formatLongEntry(name, node.children[name]);
        });

        return { success: true, items: visibleNames, output: lines.join('\n') };
    }

    changeDirectory(sessionId, targetPath = '~') {
        const session = this.getSession(sessionId);
        const fullPath = this.resolvePath(session, targetPath);
        const node = this.getNodeByPath(session, fullPath);

        if (!node) {
            return { success: false, error: `cd: ${targetPath}: No such file or directory` };
        }
        if (node.type !== 'directory') {
            return { success: false, error: `cd: ${targetPath}: Not a directory` };
        }

        session.cwd = fullPath;
        return { success: true, newDir: fullPath };
    }

    readFile(sessionId, filePath) {
        const session = this.getSession(sessionId);
        const fullPath = this.resolvePath(session, filePath);
        const node = this.getNodeByPath(session, fullPath);

        if (!node) {
            return { success: false, error: `cat: ${filePath}: No such file or directory` };
        }
        if (node.type !== 'file') {
            return { success: false, error: `cat: ${filePath}: Is a directory` };
        }
        return { success: true, content: node.content || '' };
    }

    statPath(sessionId, targetPath = '.') {
        const session = this.getSession(sessionId);
        const fullPath = this.resolvePath(session, targetPath);
        const node = this.getNodeByPath(session, fullPath);
        if (!node) {
            return { success: false, error: `No such file or directory: ${targetPath}` };
        }

        const size = node.type === 'file' ? Buffer.byteLength(node.content || '', 'utf8') : 4096;
        const baseMode = parseInt(String(node.mode || (node.type === 'directory' ? '0755' : '0644')), 8);
        // SFTP attrs.mode needs POSIX file type bits; otherwise some clients mis-detect directories.
        const fileTypeBits = node.type === 'directory' ? 0o040000 : 0o100000;
        return {
            success: true,
            fullPath,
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
            if (existingNode.type !== 'file') {
                return { success: false, error: `cannot write '${filePath}': Is a directory` };
            }
            existingNode.content = append ? `${existingNode.content || ''}${String(content)}` : String(content);
            existingNode.mtime = now();
            return { success: true };
        }

        const { parent, name } = this.getParentAndName(session, fullPath);
        if (!parent || parent.type !== 'directory') {
            return { success: false, error: `cannot write '${filePath}': No such file or directory` };
        }

        parent.children[name] = {
            type: 'file',
            owner: session.username,
            group: session.username,
            mode: '0644',
            mtime: now(),
            content: String(content)
        };
        parent.mtime = now();
        return { success: true };
    }

    createFile(sessionId, filePath, content = '') {
        const session = this.getSession(sessionId);
        const fullPath = this.resolvePath(session, filePath);
        const existingNode = this.getNodeByPath(session, fullPath);

        if (existingNode) {
            if (existingNode.type === 'directory') {
                return { success: false, error: `touch: cannot touch '${filePath}': Is a directory` };
            }
            existingNode.mtime = now();
            return { success: true };
        }

        const { parent, name } = this.getParentAndName(session, fullPath);
        if (!parent || parent.type !== 'directory') {
            return { success: false, error: `touch: cannot touch '${filePath}': No such file or directory` };
        }

        parent.children[name] = {
            type: 'file',
            owner: session.username,
            group: session.username,
            mode: '0644',
            mtime: now(),
            content
        };
        parent.mtime = now();
        return { success: true };
    }

    createDirectory(sessionId, dirPath, options = {}) {
        const session = this.getSession(sessionId);
        const fullPath = this.resolvePath(session, dirPath);
        const { parents = false } = options;

        if (fullPath === '/') {
            return { success: true };
        }

        if (!parents) {
            const existing = this.getNodeByPath(session, fullPath);
            if (existing) {
                return { success: false, error: `mkdir: cannot create directory '${dirPath}': File exists` };
            }

            const { parent, name } = this.getParentAndName(session, fullPath);
            if (!parent || parent.type !== 'directory') {
                return { success: false, error: `mkdir: cannot create directory '${dirPath}': No such file or directory` };
            }

            parent.children[name] = {
                type: 'directory',
                owner: session.username,
                group: session.username,
                mode: '0755',
                mtime: now(),
                children: {}
            };
            parent.mtime = now();
            return { success: true };
        }

        const parts = fullPath.split('/').filter(Boolean);
        let current = session.tree;
        for (const part of parts) {
            if (!current.children[part]) {
                current.children[part] = {
                    type: 'directory',
                    owner: session.username,
                    group: session.username,
                    mode: '0755',
                    mtime: now(),
                    children: {}
                };
                current.mtime = now();
            } else if (current.children[part].type !== 'directory') {
                return { success: false, error: `mkdir: cannot create directory '${dirPath}': Not a directory` };
            }
            current = current.children[part];
        }
        return { success: true };
    }

    remove(sessionId, targetPath, options = {}) {
        const session = this.getSession(sessionId);
        const fullPath = this.resolvePath(session, targetPath);
        const { recursive = false, force = false } = options;

        if (fullPath === '/') {
            return { success: false, error: "rm: cannot remove '/': Operation not permitted" };
        }

        const { parent, name } = this.getParentAndName(session, fullPath);
        if (!parent || !parent.children || !parent.children[name]) {
            if (force) {
                return { success: true };
            }
            return { success: false, error: `rm: cannot remove '${targetPath}': No such file or directory` };
        }

        const node = parent.children[name];
        if (node.type === 'directory' && !recursive) {
            return { success: false, error: `rm: cannot remove '${targetPath}': Is a directory` };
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
            return { success: false, error: `cp: cannot stat '${sourcePath}': No such file or directory` };
        }
        if (sourceNode.type === 'directory' && !recursive) {
            return { success: false, error: `cp: -r not specified; omitting directory '${sourcePath}'` };
        }

        let destinationPath = targetFullPath;
        const existingTarget = this.getNodeByPath(session, targetFullPath);
        if (existingTarget && existingTarget.type === 'directory') {
            destinationPath = path.posix.join(targetFullPath, path.posix.basename(sourceFullPath));
        }

        const { parent, name } = this.getParentAndName(session, destinationPath);
        if (!parent || parent.type !== 'directory') {
            return { success: false, error: `cp: cannot create regular file '${targetPath}': No such file or directory` };
        }

        parent.children[name] = deepClone(sourceNode);
        parent.children[name].mtime = now();
        parent.mtime = now();
        return { success: true };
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
            return { success: false, error: `find: '${startPath}': No such file or directory` };
        }

        const namePattern = options.name || '*';
        const typeFilter = options.type || null;
        const maxDepth = Number.isFinite(Number(options.maxDepth)) ? Number(options.maxDepth) : 8;
        const matcher = wildcardToRegExp(namePattern);
        const results = [];

        const walk = (node, fullPath, depth) => {
            const baseName = fullPath === '/' ? '/' : path.posix.basename(fullPath);
            const typeMatch = !typeFilter ||
                (typeFilter === 'f' && node.type === 'file') ||
                (typeFilter === 'd' && node.type === 'directory');

            if (typeMatch && matcher.test(baseName)) {
                results.push(fullPath);
            }

            if (node.type !== 'directory' || depth >= maxDepth) {
                return;
            }

            const childNames = Object.keys(node.children || {}).sort((a, b) => a.localeCompare(b));
            for (const name of childNames) {
                walk(node.children[name], path.posix.join(fullPath, name), depth + 1);
            }
        };

        walk(startNode, startFullPath, 0);
        return { success: true, items: results, output: results.join('\n') };
    }

    getPromptPath(sessionId) {
        const session = this.getSession(sessionId);
        const currentDir = session.cwd;
        const homeDir = session.homeDir;

        if (currentDir === homeDir) {
            return '~';
        }
        if (currentDir.startsWith(`${homeDir}/`)) {
            return `~${currentDir.substring(homeDir.length)}`;
        }
        return currentDir;
    }

    getSessionContext(sessionId) {
        const session = this.getSession(sessionId);
        const listingResult = this.listDirectory(sessionId, '.', { all: true, long: false });
        return {
            username: session.username,
            cwd: session.cwd,
            promptPath: this.getPromptPath(sessionId),
            directoryListing: listingResult.success ? listingResult.items.slice(0, 60) : []
        };
    }

    cleanupSession(sessionId) {
        this.sessions.delete(sessionId);
    }
}

module.exports = VirtualFileSystem;
