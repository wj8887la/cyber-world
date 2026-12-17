# CYBER WORLD — 完整赛博社区

基于 Cloudflare Workers + D1 + 静态前端。包含注册/登录、首位用户站长权限、社区动态、评论、点赞、个人简介、公告和基础用户管理接口。

## 目录
- `public/`：前端页面、样式、浏览器逻辑
- `src/index.js`：Cloudflare Worker API
- `migrations/0001_init.sql`：初始 D1 数据库结构
- `migrations/0002_phase2.sql`：第二阶段增量数据库迁移
- `wrangler.toml`：部署配置

## 部署（GitHub + Cloudflare）

### 1. 上传源码
将 ZIP 解压后，把里面所有文件和文件夹上传到 GitHub 仓库 `wj8887la/cyber-world` 根目录。不要只上传 ZIP。

### 2. 创建 D1 数据库
在 Cloudflare Dashboard → Workers & Pages → D1 SQL Database → Create database，名称填 `cyber-world-db`。
创建后复制 Database ID，替换 `wrangler.toml` 中：
`database_id = "REPLACE_WITH_YOUR_D1_DATABASE_ID"`

### 3. 绑定 D1
Cloudflare Dashboard → Workers & Pages → Create → Workers → Import a repository，连接 GitHub 仓库。
Build command 可留空；部署命令使用 `npx wrangler deploy`。
在 Worker Settings → Bindings 添加 D1 database binding：
- Variable name：`DB`
- Database：`cyber-world-db`
同时确保 Assets 配置指向 `./public`，binding 名称为 `ASSETS`。
也可按 Wrangler Git integration 配置让 wrangler.toml 中的 D1 binding 自动生效。

### 4. 初始化数据库
本地安装 Node.js 后，在项目目录运行：
```bash
npm install
npx wrangler d1 migrations apply cyber-world-db --remote
```
如果没有本地终端，可在 Cloudflare D1 数据库的 Console 中执行 `migrations/0001_init.sql` 全部 SQL。

### 5. 首次注册
部署成功后打开网站，注册第一个账号。**第一个注册成功的用户自动成为管理员**。请使用强密码并妥善保管账号。之后注册的用户为普通用户。

## API
- `GET /api/health`
- `POST /api/register` `{username,email,password}`
- `POST /api/login` `{identity,password}`
- `POST /api/logout`
- `GET/PATCH /api/me`
- `GET/POST /api/posts`
- `DELETE /api/posts/:id`
- `GET/POST /api/posts/:id/comments`
- `POST /api/posts/:id/like`
- `GET /api/announcements`
- 管理员：`GET /api/admin/stats`、`GET /api/admin/users`、`PATCH /api/admin/users/:id`、`POST /api/admin/announcements`、`DELETE /api/admin/announcements/:id`

## 重要说明
- 真实用户与社区数据存放在 D1，不是浏览器 localStorage。
- 密码使用 PBKDF2-SHA256 派生并加盐；数据库只保存派生值。
- 登录会话为 HttpOnly、Secure、SameSite=Lax Cookie，有效期 7 天。
- 首位注册用户自动成为管理员。请在公开宣传前先注册站长账号。
- 管理界面目前提供统计、公告发布和用户列表查看；用户封禁/角色修改 API 已提供，后续可继续补齐可视化管理操作。
- 上线前建议添加 Cloudflare Turnstile 防机器人、登录/注册限流、邮件验证、密码重置、内容举报与备份流程。当前版本是可运行的 MVP，不应视为已完成企业级安全审计。


## 第二阶段新增功能

- 公开用户资料统计、关注/取消关注、关注列表
- 帖子编辑（作者或管理员）、收藏/取消收藏、我的收藏
- 私信发送、收件箱和双方会话读取
- 帖子/评论/用户举报提交，管理员查看与处理举报
- 注册和登录按来源 IP 的 D1 简易限流（注册 5 次/小时，登录 10 次/15 分钟）
- 个人中心可设置简介和头像图片 URL

### 第二阶段部署

1. **先备份 Cloudflare D1 数据库**，不要删除或重建原数据库。
2. 将本项目文件更新到 GitHub 仓库根目录，保留现有 `wrangler.toml` 的真实 `database_id`。
3. 在项目目录执行 `npx wrangler d1 migrations apply cyber-world-db --remote`，只会新增 `0002_phase2.sql` 中的表和索引。
4. 部署 Worker：`npx wrangler deploy`，或等待 Cloudflare Git 集成自动部署。
5. 登录后测试关注、收藏、私信和举报功能。

注意：D1 简易限流需要迁移 `0002_phase2.sql` 成功后才可使用。头像字段接受图片 URL；当前没有内置图片上传存储。举报处理目前仅更新状态，不会自动删除内容。私信目前是基础文本消息，不含实时推送、附件、端到端加密或消息撤回。项目尚未经过独立安全审计，建议先在测试环境验证再用于公开社区。


## Phase 3 upgrade

1. Back up your production D1 database before applying migrations.
2. Apply the additive migration: `npx wrangler d1 migrations apply cyber-world-db --remote`. This adds notifications, points ledger and media metadata without dropping existing tables.
3. In Cloudflare R2, create a bucket named `cyber-world-media` in the same account. The `MEDIA_BUCKET` binding is declared in `wrangler.toml`. If you use a different bucket name, update `bucket_name` to match.
4. Keep your existing production D1 `database_id` unchanged. Do not replace it with the placeholder from any template.
5. Deploy the Worker after the R2 bucket binding exists. Images are served through `/media/...`; uploads are limited to JPG, PNG, WEBP and GIF up to 4 MB.

Phase 3 adds an in-app notification feed, points/levels and leaderboard, five-second polling for direct-message conversations, and R2 image upload. Chat polling is near-real-time, not a WebSocket connection. Email, push notifications, image moderation, and end-to-end encrypted chat are not included.


## Phase 4 upgrade

新增在线状态心跳、每日签到（每日一次 +5 XP）、成就列表与自动解锁评估、个人主题切换、管理员运营概览 API。

部署前备份 D1；执行 `npx wrangler d1 migrations apply cyber-world-db --remote` 应用 `0004_phase4.sql`，保留原有 `database_id` 与 R2 bucket 绑定，然后部署 Worker。在线状态由前端每 30 秒心跳更新，在线定义为最近 2 分钟内活跃。

注意：成就解锁评估由用户查看成就时触发；主题目前是个人资料侧栏与 CSS 变量的基础配色切换，不包含头像框商城。管理员运营概览 API 为 `/api/admin/overview`。


## Phase 5（本次升级）
- 积分商城：积分兑换主题/徽章；唯一库存约束避免重复购买；扣分记入积分账本。
- 我的背包：查看已兑换商品。
- 社区活动中心：创建活动、直播预约、语音房间条目；支持报名、房间状态管理和可选 HTTPS 外部链接。
- 安全审计：记录商城兑换、房间创建/状态变更；管理员可在控制台输入 `L` 查看最近日志。
- 社区助手：本地规则问答，不连接外部 AI API。

### 第五阶段迁移
先确认 `wrangler.toml` 中 D1 `database_id` 是现有线上数据库的真实 ID，再执行：
```bash
npx wrangler d1 migrations apply cyber-world-db --remote
```
本迁移只新增表和商品种子数据，不删除既有用户、帖子或积分数据。

### 功能边界
“直播/语音房间”目前是预约、报名和状态管理，不包含实时音视频传输。真正的直播或语音通话需要单独接入媒体/WebRTC 服务。社区助手为规则问答，不是大语言模型。


## Phase 5（第五阶段升级）
- 积分商城：使用积分兑换主题与徽章，扣分写入积分账本；重复兑换受唯一约束保护。
- 我的背包：查看兑换记录；主题商品可从背包启用。
- 社区活动中心：创建活动、直播预约、语音房间条目，支持报名、状态管理和 HTTPS 外部会议/直播链接。
- 安全审计：记录商城兑换/使用、活动创建/状态变更、用户举报及管理员处理；管理员控制台输入 `L` 查看最近100条记录。
- 社区助手：规则问答，不连接外部 AI API。

### 第五阶段数据库升级
请使用你现有的 D1 数据库，不要新建数据库。先确认 `wrangler.toml` 中的 `database_id` 是线上真实 ID，然后在项目目录运行：
```bash
npx wrangler d1 migrations apply cyber-world-db --remote
```
本次 `0005_phase5.sql` 只新增表、索引和商城初始商品，不删除既有用户、帖子、消息或积分数据。

### 功能边界与费用
“直播/语音房间”当前提供预约、报名和状态管理，不提供实时音视频传输。真正直播或语音通话需要另外接入媒体/WebRTC 服务，可能产生费用。社区助手是本地规则问答，不是大语言模型，也不会调用付费 AI 服务。


## Phase 6（第六阶段）
- 站内搜索：搜索帖子标题/正文、活跃用户资料和活动条目。
- SEO 基础：Open Graph / Twitter 元数据、`/robots.txt`、`/sitemap.xml`。
- 安全响应头：为 Worker 返回的 API、静态资源和媒体响应添加基础安全头。
- 移动端搜索布局和键盘焦点可见样式。

## 前六阶段整合包说明
本包以你上传的第四阶段累计源码为结构基础，叠加第五阶段源码与 `0005_phase5.sql`，并加入第六阶段搜索、SEO 与安全响应头。`migrations/` 包含 `0001_init.sql` 至 `0005_phase5.sql`。图片素材位于 `public/assets/`。

### 部署前必须检查
1. 先备份 GitHub 仓库与 Cloudflare D1 数据库。
2. 将 `wrangler.toml` 中的 `database_id` 替换为你现有线上 D1 的真实 ID；不要创建新数据库，也不要把生产 ID 留成占位符。
3. 保留现有 R2 bucket `cyber-world-media`，确认 `MEDIA_BUCKET` 绑定有效；若线上 bucket 名称不同，只调整 bucket_name，不要删除 bucket。
4. 确认 Cloudflare Workers Assets 绑定与 D1/R2 bindings 和本文件一致。
5. 先在测试环境执行迁移并验证，再提交到生产 GitHub 仓库。若线上已应用某些迁移，不要手动重复执行；检查 Wrangler 迁移记录。
6. 应用尚未执行的增量迁移：`npx wrangler d1 migrations apply cyber-world-db --remote`，随后部署：`npx wrangler deploy`。
7. 验证 `/api/health`、`/robots.txt`、`/sitemap.xml`、`/api/search?q=cyber`，并实际测试登录、发帖、评论、私信、签到、商城、活动及管理员接口。

### 功能边界与验证声明
- 活动中心中的直播/语音仍是预约、报名和状态管理，不是实时音视频服务。
- 私信采用轮询，不是 WebSocket；社区助手是本地规则问答，不是外部大模型。
- 本 ZIP 的 JS 语法与本地 SQLite 迁移链会做静态/本地检查；这不等于 Cloudflare 线上部署或真实账号端到端测试。
- `wrangler.toml` 中数据库 ID 为占位符，必须在部署前替换。
