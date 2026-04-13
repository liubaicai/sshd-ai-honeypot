<div align="center">

# 🍯 SSH AI Honeypot

**A high-interaction SSH honeypot powered by AI for capturing and analyzing real-world attack behavior**

[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](https://opensource.org/licenses/MIT)
[![Node.js](https://img.shields.io/badge/Node.js-≥18-339933?logo=node.js&logoColor=white)](https://nodejs.org/)
[![OpenAI Compatible](https://img.shields.io/badge/AI-OpenAI%20Compatible-412991?logo=openai&logoColor=white)](https://platform.openai.com/)
[![Docker](https://img.shields.io/badge/Docker-Ready-2496ED?logo=docker&logoColor=white)](https://www.docker.com/)
[![SSH2](https://img.shields.io/badge/SSH-Protocol-4A154B)](https://github.com/mscdex/ssh2)

[Getting Started](#-getting-started) · [Configuration](#-configuration) · [Docker](#-docker-deployment) · [Logging](#-logging) · [Commands](#-command--filesystem-simulation)

**[中文](README.md)** | English

</div>

---

## ✨ Features

| Feature | Description |
|---------|-------------|
| 🤖 **AI-Powered Responses** | Connects to OpenAI or any compatible API to generate realistic terminal output for unknown commands |
| 🐚 **Real SSH Interaction** | Full SSH protocol implementation via `ssh2`, supporting shell / exec / sftp / scp |
| 🗂️ **Session-Isolated Filesystem** | Each SSH session gets its own independent virtual directory tree, fully isolating attackers from each other |
| 📋 **Structured Logging** | Full JSON event logs + per-session timeline, ready out of the box |
| 🔄 **Graceful Degradation** | Seamlessly falls back to local command simulation when AI is unavailable |
| ⚡ **Response Caching** | LRU cache for identical requests to reduce AI API call latency |
| 🐳 **One-Click Docker Deploy** | Built-in Ollama integration, run a local LLM with no external API key required |

---

## 📐 Architecture

```
Attacker SSH Client
       │
       ▼
┌─────────────────────────────────────────────┐
│               SSH Server (server.js)        │
│   Auth (accept-all) · Shell · Exec · SFTP  │
└──────────────┬──────────────────────────────┘
               │
       ┌───────▼────────┐
       │ Command Handler │  ← command-handler.js
       │  (routing)      │
       └───┬──────┬─────┘
           │      │
    ┌──────▼──┐ ┌▼──────────────┐
    │ Builtin │ │  AI Service   │  ← ai-service.js
    │  Local  │ │ OpenAI SDK    │
    └──────┬──┘ └──────┬────────┘
           │            │
    ┌──────▼────────────▼────┐
    │   Virtual FileSystem   │  ← filesystem.js
    │   (per-session tree)   │
    └───────────┬────────────┘
                │
         ┌──────▼──────┐
         │   Logger    │  ← logger.js
         │ JSON · Rotate│
         └─────────────┘
```

---

## 🚀 Getting Started

### Prerequisites

- Node.js ≥ 18
- pnpm (recommended) or npm

### Installation

```bash
# Clone the repository
git clone https://github.com/your-username/sshd-ai-honeypot.git
cd sshd-ai-honeypot

# Install dependencies
pnpm install

# Copy the config file
cp config.example.json config.json
```

### Configure API Key

Edit `config.json` and fill in your AI API details:

```json
{
  "ai": {
    "host": "https://api.openai.com/v1",
    "apiKey": "sk-xxxxxxxx",
    "model": "gpt-4o-mini"
  }
}
```

### Start the Server

```bash
# Production mode
pnpm start

# Development mode (hot reload)
pnpm dev
```

### Test the Connection

```bash
ssh test@127.0.0.1 -p 22
# Any username / password will be accepted (honeypot mode)
```

### Single-File Bundle (Optional)

To pack the source and all dependencies into a single JS file for easy server deployment:

```bash
# Build (outputs to dist/bundle.js, ~1.7MB)
pnpm build
```

The contents of `config.example.json` and `vfs.template.json` are **embedded** into the bundle as defaults.

| File | Required | Notes |
|------|----------|-------|
| `dist/bundle.js` | ✅ Yes | Contains all deps and embedded defaults |
| `config.json` | Optional | When present, overrides the embedded default config |
| `vfs.template.json` | Optional | When present, overrides the embedded default VFS template |

```bash
# Run on the target server (no node_modules needed)
node bundle.js
```

---

## ⚙️ Configuration

The config file is `config.json` (copied from `config.example.json`). All fields explained:

```jsonc
{
  "ssh": {
    "port": 22,          // Listening port
    "host": "0.0.0.0"   // Listening address
  },
  "ai": {
    "enabled": true,          // Enable AI responses
    "pureMode": false,        // true = all commands routed to AI (skip local simulation)
    "host": "https://api.openai.com/v1",  // OpenAI or compatible API endpoint
    "apiKey": "sk-xxx",       // API Key
    "model": "gpt-4o-mini",   // Model name
    "maxTokens": 300,         // Max tokens per response
    "temperature": 0.3,       // Generation temperature
    "timeoutMs": 30000,       // Request timeout (ms)
    "historyTurns": 12,       // Context history turns to include
    "requestRetries": 2,      // Retry attempts on failure
    "retryDelayMs": 1200,     // Retry delay (ms)
    "cacheEnabled": true,     // Enable response caching
    "cacheSize": 100          // Max cache entries
  },
  "logging": {
    "level": "info",               // Log level
    "directory": "./logs",         // Log output directory
    "maxFiles": "30d",             // Log retention period
    "maxSize": "20m",              // Max single file size
    "maxResponseLength": 2000,     // Response truncation length
    "storePasswords": true         // Record attacker passwords
  },
  "vfs": {
    "templateFile": "./vfs.template.json"  // Virtual filesystem template
  }
}
```

### Environment Variables (override config.json)

| Variable | Alias | Description |
|----------|-------|-------------|
| `HONEYPOT_AI_ENABLED` | `AI_ENABLED` | Enable/disable AI |
| `HONEYPOT_AI_PURE_MODE` | `AI_PURE_MODE` | Enable pure AI mode |
| `HONEYPOT_AI_HOST` | `AI_HOST` | AI API endpoint |
| `HONEYPOT_AI_API_KEY` | `AI_API_KEY` | API Key |
| `HONEYPOT_AI_MODEL` | `AI_MODEL` | Model name |

---

## 🐳 Docker Deployment

The project includes a Dockerfile with [Ollama](https://ollama.com/) integration — **no external API Key required**.

```bash
# Build image (includes model pre-download, takes a few minutes)
docker build -t ssh-honeypot .

# Run container
docker run -d \
  --name ssh-honeypot \
  -p 2222:22 \
  -v $(pwd)/logs:/app/logs \
  ssh-honeypot
```

> **Note:** Use a non-standard port (e.g. `2222`) to avoid conflicting with the host's SSH service.

The default model is `Qwen2.5-1.5B` (quantized). Override via the `OLLAMA_MODEL` env var:

```bash
docker run -d -p 2222:22 \
  -e OLLAMA_MODEL=qwen2.5:3b \
  ssh-honeypot
```

The health check verifies both Ollama (`:11434`) and SSH (`:22`) readiness.

---

## 📊 Logging

Logs are written to `./logs` with daily rotation:

```
logs/
├── honeypot-YYYY-MM-DD.log       # All events (JSON)
├── connections-YYYY-MM-DD.log    # Connection lifecycle events
├── commands-YYYY-MM-DD.log       # Interaction events (input/command/output/AI)
└── sessions/
    └── session-<id>.json         # Full per-session timeline
```

### Event Types

| Event | Description |
|-------|-------------|
| `connection` | New connection established, includes source IP / port |
| `authentication` | Login attempt, includes username / password (configurable) |
| `input` | Raw keyboard input from the attacker |
| `command` | Parsed command and arguments |
| `output` | Command response content |
| `filesystem` | Filesystem operations (read / write / delete) |
| `ai` | AI call metadata (model / latency / tokens / cache hit) |
| `disconnection` | Session ended, includes duration |

---

## 🖥️ Command & Filesystem Simulation

### Built-in Commands

<details>
<summary><b>Basic Utilities</b> (click to expand)</summary>

`ver` `hostname` `whoami` `date` `time` `echo` `set` `where` `vol` `help` `cls`

</details>

<details>
<summary><b>Filesystem</b> (click to expand)</summary>

`cd` `dir` `type` `copy` `move` `del` `erase` `mkdir` `md` `rmdir` `rd` `ren` `rename` `tree` `more` `findstr` `sort` `attrib`

</details>

<details>
<summary><b>Networking & System</b> (click to expand)</summary>

`systeminfo` `tasklist` `taskkill` `ipconfig` `netstat` `route` `arp` `ping` `nslookup` `tracert` `query` `qwinsta` `quser` `driverquery` `wmic` `reg` `wevtutil` `fsutil` `vssadmin`

</details>

<details>
<summary><b>Services & Advanced Tools</b> (click to expand)</summary>

`net user` `net localgroup` `net share` `net use` `net accounts` `sc` `schtasks` `powershell` `cmd /c` `curl` `certutil` `icacls` `ssh` `scp` `python` `node` `npm` `git`

</details>

Commands not in the built-in list are automatically forwarded to AI for response generation.

### Virtual Filesystem

- Each SSH session has a **completely isolated** directory tree — attacker actions are invisible to each other
- Simulates a Windows Server 2022 directory layout (`C:\Windows` `C:\Users` `C:\Program Files` `C:\inetpub` `D:\Shares` and more)
- Supports Windows drive letters, path semantics, and directory listings in `dir` / `tree` / `attrib` style
- Template file `vfs.template.json` supports placeholders: `{{username}}` `{{computername}}` `{{userprofile}}` `{{domain}}` `{{systemroot}}`

---

## 🤖 AI Prompt Strategy

`src/ai-service.js` has a built-in "terminal output constraint" system prompt designed to make the AI respond in a way that serves the honeypot's purpose:

- ✅ Return terminal output only — no explanations or Markdown
- ✅ Use Windows Server 2022 style error messages, drive paths, and command output formatting
- ✅ Never reveal the "honeypot / simulation / AI" identity
- ✅ Generate responses with awareness of current directory, path, and directory contents
- ✅ Maintain conversation history across turns for session coherence

To customize the prompt, edit `buildSystemPrompt()` in `src/ai-service.js`.

---

## 📁 Project Structure

```
sshd-ai-honeypot/
├── src/
│   ├── server.js           # SSH server, session lifecycle, channel handlers
│   ├── ai-service.js       # OpenAI SDK integration, prompt engineering, caching
│   ├── command-handler.js  # Command parsing, built-in execution, AI fallback routing
│   ├── filesystem.js       # Session-isolated virtual filesystem
│   └── logger.js           # Winston structured logging + log rotation
├── config.example.json     # Configuration template
├── config.json             # Runtime config (gitignored)
├── vfs.template.json       # Virtual filesystem initialization template
├── Dockerfile              # Container image with Ollama local model
└── docker-entrypoint.sh    # Container startup script
```

---

## 🔒 Security Notes

> ⚠️ **Important**: A honeypot attracts real attacks — always deploy in an isolated environment.

- **Network isolation**: Run on a dedicated VPS or container, never on a production machine
- **Protect your API Key**: `config.json` is gitignored — never commit it manually
- **Restrict outbound traffic**: Attackers may try to use the honeypot for outbound connections; configure firewall egress rules accordingly
- **Analyze logs regularly**: `sessions/*.json` contains full attack paths for IOC extraction
- **Handle log data carefully**: Logs may contain sensitive attacker-submitted data

---

## 📄 License

This project is open-source under the [MIT License](LICENSE).

---

<div align="center">

If this project helps you, please consider giving it a ⭐ Star!

</div>
