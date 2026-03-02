# AI-Powered SSH Honeypot

一个用于攻击行为观察的 SSH 蜜罐服务。  
特性包括：

- 真实 SSH 协议交互（`ssh2`）
- 统一结构化日志（连接、认证、输入、输出、命令、文件系统、AI）
- 每会话独立虚拟文件系统（防止攻击者相互污染）
- 命令模拟 + AI 回退（OpenAI 官方 SDK）

## 1. 安装

```bash
npm install
```

## 2. 配置

复制示例配置：

```bash
copy config.example.json config.json
```

`config.json` 关键字段：

```json
{
  "ssh": {
    "port": 22,
    "host": "0.0.0.0"
  },
  "ai": {
    "enabled": true,
    "pureMode": false,
    "host": "https://api.openai.com/v1",
    "apiKey": "sk-xxx",
    "model": "gpt-4o-mini",
    "maxTokens": 300,
    "temperature": 0.3,
    "timeoutMs": 30000,
    "historyTurns": 12,
    "requestRetries": 2,
    "retryDelayMs": 1200,
    "cacheEnabled": true,
    "cacheSize": 100
  },
  "logging": {
    "level": "info",
    "directory": "./logs",
    "maxFiles": "30d",
    "maxSize": "20m",
    "maxResponseLength": 2000,
    "storePasswords": true
  },
  "vfs": {
    "templateFile": "./vfs.template.json"
  }
}
```

说明：

- `ai.host` 支持 OpenAI 和 OpenAI-compatible 服务（会自动兼容 `/v1`）。
- 如果 AI 不可用，系统会自动降级为本地命令模拟，不会中断交互。
- `ai.pureMode=true` 时，命令将优先且仅由 AI 生成响应（不走本地命令模拟）。
- `ai.cacheEnabled=true` 且 `ai.cacheSize=100` 时，会缓存最近 100 条 AI 响应，相同请求直接命中缓存。
- `vfs.templateFile` 指向虚拟文件系统模板 JSON，你可以直接改这个文件来模拟不同系统镜像。
- 下面这些环境变量会覆盖 `config.json`（优先级更高）：
  - `HONEYPOT_AI_ENABLED` 或 `AI_ENABLED`
  - `HONEYPOT_AI_PURE_MODE` 或 `AI_PURE_MODE`
  - `HONEYPOT_AI_HOST` 或 `AI_HOST`
  - `HONEYPOT_AI_API_KEY` 或 `AI_API_KEY`
  - `HONEYPOT_AI_MODEL` 或 `AI_MODEL`

## 3. 启动

```bash
npm start
```

测试连接：

```bash
ssh test@127.0.0.1 -p 22
```

认证策略是蜜罐模式：默认接受所有登录尝试并记录用户名/口令。
交互终端支持上下键浏览当前会话历史命令。

## 4. 日志设计（统一事件）

日志目录默认 `./logs`，按天轮转：

- `honeypot-YYYY-MM-DD.log`：全量事件（JSON）
- `connections-YYYY-MM-DD.log`：连接生命周期事件
- `commands-YYYY-MM-DD.log`：交互事件（输入/命令/输出/文件系统/AI）
- `sessions/session-<id>.json`：单会话时间线

核心事件类型：

- `connection`
- `authentication`
- `input`
- `command`
- `output`
- `filesystem`
- `ai`
- `disconnection`

## 5. 命令与文件系统模拟

内置命令：

- 基础：`whoami` `id` `hostname` `date` `uptime` `uname` `echo` `printf` `history` `env` `groups` `which`
- 文件系统：`pwd` `ls` `ll` `cd` `cat` `touch` `mkdir` `rm` `cp` `mv` `find` `head` `tail` `wc` `grep` `chmod` `chown`
- 系统模拟：`ps` `top` `netstat` `ss` `ifconfig` `ip` `route` `ping` `nslookup` `dig` `traceroute` `df` `free` `mount` `dmesg` `iptables` `ufw` `who` `w` `last` `lsb_release` `lsblk` `lscpu` `hostnamectl` `timedatectl` `crontab` `journalctl` `service` `systemctl` `lsof` `ssh-keygen` `scp` `rsync` `nc` `netcat` `nmap` `nohup` `at` `atq` `useradd` `adduser` `usermod` `chattr` `docker` `docker-compose` `kubectl` `python` `python3` `node` `npm` `git` `sudo` `su` `passwd` `wget` `curl` `ssh` `apt`

文件系统行为：

- 每个 SSH 会话有独立目录树和当前目录
- 支持 `ls -la`、`mkdir -p`、`rm -rf`、`cp -r`
- 默认 Linux 风格目录结构（`/bin`、`/boot`、`/dev`、`/etc`、`/home`、`/proc`、`/usr`、`/var` 等）
- 模板文件：`vfs.template.json`，支持占位符 `{{username}}`、`{{home}}`、`{{hostname}}`

## 6. AI 提示词策略（已内置）

`src/ai-service.js` 使用 OpenAI 官方 SDK，并内置了“终端输出约束”提示词：

- 只返回终端输出，不返回解释/Markdown
- 保持 Linux 命令行风格错误信息
- 不泄露“蜜罐/模拟/AI”身份
- 结合当前目录、prompt 路径和目录内容上下文生成响应

如果你想自定义提示词，修改 `AIService.buildSystemPrompt()` 即可。

## 7. 重要实现文件

- `src/server.js`：SSH 协议、会话生命周期、shell/exec 处理
- `src/logger.js`：统一日志事件模型 + 会话归档
- `src/filesystem.js`：会话隔离虚拟文件系统
- `src/command-handler.js`：命令解析、模拟执行、AI 回退
- `src/ai-service.js`：OpenAI SDK 接入和提示词编排

## 8. 安全建议

- 请在隔离环境部署蜜罐，不要直接暴露生产主机。
- `config.json` 包含敏感信息时请加入 `.gitignore`。
- 定期分析 `sessions/*.json` 提取 IOC 与攻击路径。
