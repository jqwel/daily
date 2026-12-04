# daily

Daily 是一套双语主题图鉴。地图、城市、作品与人物各有入口，相关的地点和故事可以交叉浏览。

## 在线预览

- [Daily 项目首页](https://jqwel.github.io/daily/)
- [Meridian Atlas 世界地图集](https://jqwel.github.io/daily/meridian-atlas/)

在 GitHub Pages 或其他静态页面打开世界地图以外的词条时，点「提 Issue」可在新标签页打开本仓库的 GitHub 反馈表单。正文会带入词条、来源页面和本站 GitHub Pages 的「在全站查词中查看」链接。点开链接即可查看对应词库中这条词的释义。登录 GitHub 后可补充说明并提交反馈。

## 本地词条校对

在项目根目录运行以下命令，然后打开 [本地 Daily](http://127.0.0.1:4173/)。

```sh
node server.mjs
```

打开世界地图以外的词条时，可点「加入待校对」将该词写入 `todo/word-revisions.md` 的「待校对词汇」小节。已在清单中的词显示「取消待校对」，点击即可移出，之后可以重新加入。首次加入时会自动创建缺失的目录和清单。此按钮仅在本地 Node 服务提供的页面显示。

本地接口 `GET /api/word-revisions` 返回当前待校对词形数组 `words`。对同一路径发送 `POST` 或 `DELETE` 请求时，用 JSON 字段 `word` 指定词条。`POST` 新增时返回 201，重复加入时返回 200。`DELETE` 按规范化词形移出条目，返回 200，响应字段 `removed` 表示本次是否实际移除了条目。
