# CYBER WORLD 前六阶段整合包部署清单

## 文件覆盖
将本 ZIP 解压后的项目根目录内容放入 GitHub 仓库根目录。请先备份现有仓库。

## Cloudflare 配置
- 保留现有 D1 数据库，`DB` binding 指向原数据库。
- `wrangler.toml` 的 `database_id` 必须填写现有数据库 ID。
- 保留并核对 R2 `MEDIA_BUCKET` binding 与 bucket 名称。
- `ASSETS` binding 指向 `./public`。

## 数据迁移
先查看线上 D1 已执行迁移记录，只应用缺失的迁移（0001 至 0005）。不要删除数据库、不要重置数据。生产环境前建议先在测试数据库验证迁移链。

```bash
npm install
npx wrangler d1 migrations list cyber-world-db --remote
npx wrangler d1 migrations apply cyber-world-db --remote
npx wrangler deploy
```

## 验收
- `/api/health`
- `/robots.txt`
- `/sitemap.xml`
- `/api/search?q=cyber`
- 注册/登录、帖子/评论/点赞、关注/收藏、私信、通知、积分/签到/成就、商城/背包、活动中心、管理员接口。

## 重要限制
本包未连接你的 Cloudflare 账户，也未替你部署。迁移链已在本地 SQLite 环境检查；真实 D1、R2、线上域名和全部交互仍需部署后验证。
