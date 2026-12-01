# Stilluno control service

Node.js 24 原生 TypeScript 服务。开发与接线说明：[backend-development.md](../../docs/backend-development.md)。

```sh
npm ci
cp services/control/.env.example services/control/.env
npm start --workspace=@stilluno/control
```

默认仅监听 `127.0.0.1:8787`。`GET /health` 可用；未配置 Apple 时付费兑换与通知处理返回 503。本服务不会将开发授权当作 Apple 购买，也不提供 URL 查询/PIR 替代接口。

```sh
npm test --workspace=@stilluno/control
npm run check --workspace=@stilluno/control
```
