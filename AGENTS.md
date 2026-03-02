# AGENTS.md - AI-Powered SSH Honeypot

## Project Overview

This is an AI-powered SSH honeypot server that simulates a Linux environment to capture and analyze attack behavior. Built with Node.js using the `ssh2` library for SSH protocol handling and OpenAI SDK for AI-generated command responses.

## Build/Run Commands

```bash
# Install dependencies
pnpm install

# Start production server
npm start

# Start development server with hot reload
npm run dev

# Test connection
ssh test@127.0.0.1 -p 22
```

**Note**: No test framework or lint commands are currently configured. Consider adding Vitest or Jest for testing, and ESLint with Prettier for linting.

## Project Structure

```
src/
  server.js         - SSH server, session lifecycle, channel handlers (shell/exec/sftp/scp)
  ai-service.js     - OpenAI SDK integration, prompt engineering, response caching
  logger.js         - Winston-based structured logging with daily rotation
  filesystem.js     - Per-session virtual filesystem with Linux directory simulation
  command-handler.js - Command parsing, builtin commands, AI fallback
config.json         - Runtime configuration (gitignored, copy from config.example.json)
config.example.json - Example configuration template
vfs.template.json   - Virtual filesystem template for session initialization
```

## Configuration

Copy `config.example.json` to `config.json` before running. Key sections:

- `ssh` - Server host/port
- `ai` - OpenAI/compatible API settings (model, host, apiKey, caching)
- `logging` - Log level, directory, retention
- `vfs` - Virtual filesystem template path

Environment variables override config (higher priority):
- `HONEYPOT_AI_ENABLED` / `AI_ENABLED`
- `HONEYPOT_AI_PURE_MODE` / `AI_PURE_MODE`
- `HONEYPOT_AI_HOST` / `AI_HOST`
- `HONEYPOT_AI_API_KEY` / `AI_API_KEY`
- `HONEYPOT_AI_MODEL` / `AI_MODEL`

## Code Style Guidelines

### Imports

```javascript
// Node.js built-ins first
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

// Third-party modules second
const { Server } = require('ssh2');
const winston = require('winston');

// Local modules last
const Logger = require('./logger');
const AIService = require('./ai-service');
```

### Module Exports

Use CommonJS style (class at bottom):

```javascript
class MyClass {
    constructor(config) {
        this.config = config;
    }
}

module.exports = MyClass;
```

### Naming Conventions

- **Classes**: PascalCase (`AIService`, `VirtualFileSystem`, `CommandHandler`)
- **Functions/Methods**: camelCase (`handleCommand`, `buildSystemPrompt`, `initSession`)
- **Constants**: UPPER_SNAKE_CASE for true constants (`SFTP_STATUS`, `SFTP_OPEN_MODE`)
- **Private methods**: No underscore prefix, just use context
- **Files**: kebab-case (`ai-service.js`, `command-handler.js`)

### Function Definitions

Prefer regular functions and methods over arrow functions for class methods:

```javascript
// Preferred for class methods
handleBuiltin(sessionId, cmd, args) {
    // ...
}

// Arrow functions for closures/callbacks
const redrawInputLine = () => {
    channel.write(`\r\x1b[2K${getPrompt(sessionId)}${commandBuffer}`);
};
```

### Error Handling

- Return result objects with `{ success, error, ...data }` pattern
- Log errors with context using `logger.error(message, { ...meta })`
- Never crash on user input; always degrade gracefully

```javascript
// Filesystem operations pattern
if (!node) {
    return { success: false, error: `No such file or directory: ${targetPath}` };
}
return { success: true, content: node.content };
```

### Async Patterns

- Use `async/await` for asynchronous operations
- Handle errors with try/catch and log appropriately
- Use `Promise.resolve()` for promise chaining when needed

```javascript
try {
    await executeCommand(sessionId, channel, command);
} catch (error) {
    logger.error('Command execution failed', { sessionId, error: error.message, stack: error.stack });
    channel.write('Internal error\r\n');
}
```

### String Handling

- Use template literals for string interpolation
- Use `String(value)` for safe string conversion
- Chinese strings are used for log messages (maintain consistency)

```javascript
const message = `ls: cannot access '${targetPath}': No such file or directory`;
logger.info('SSH 主机密钥已保存', { keyPath });
```

### Object Patterns

- Use destructuring for function parameters
- Default values in destructuring

```javascript
constructor(config = {}, logger = null) {
    this.config = config.ai || {};
    this.logger = logger;
}

listDirectory(sessionId, targetPath = '.', options = {}) {
    const { all = false, long = false } = options;
}
```

### State Management

- Session state stored in `Map` objects (`activeSessions`, `sessionState`, `sessions`)
- Always check for existence before access
- Clean up on session end to prevent memory leaks

```javascript
function getSessionState(sessionId) {
    return activeSessions.get(sessionId);
}

cleanupSession(sessionId) {
    this.sessions.delete(sessionId);
}
```

### Logging

Use the Logger class methods:

```javascript
logger.info('Server started', { host, port });
logger.warn('AI service unavailable, falling back to local simulation');
logger.error('Connection failed', { sessionId, error: error.message });
logger.logCommand(sessionId, command, response, aiGenerated, { exitCode });
```

### Comments

- No comments in production code unless absolutely necessary
- Let the code be self-documenting through clear naming
- Exception: Complex regex or protocol-specific constants may have brief notes

## Key Architectural Patterns

1. **Session Isolation**: Each SSH session gets its own virtual filesystem state
2. **Command Pipeline**: Commands flow through builtin → filesystem → special → AI fallback
3. **Graceful Degradation**: If AI fails, local command simulation takes over
4. **Structured Logging**: All events are logged as JSON with consistent schema

## Security Considerations

- `config.json` contains sensitive API keys - never commit it
- The honeypot accepts all authentication attempts (by design)
- Deploy in isolated environments only
- Log files may contain attacker data - handle appropriately