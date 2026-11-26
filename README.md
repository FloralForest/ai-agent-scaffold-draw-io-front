# 流程图工作台

基于 Next.js 和 `react-drawio` 的基础编辑页面，接入说明见 [react-drawio 参考文档](docs/react-drawio.md)。

## 启动

在本项目目录打开终端，使用受支持的 Node.js LTS 版本运行：

```powershell
npm ci
npm run dev -- --hostname 127.0.0.1 --port 3000
```

浏览器打开 [http://127.0.0.1:3000](http://127.0.0.1:3000)。IDEA 中可直接运行 `package.json` 的 `dev` 脚本；如果 3000 端口被占用，可将端口改为 3001。

## 使用

- 首屏加载“开始 → 处理任务 → 完成”示例，可直接修改节点、拖拽图形和连线。
- 点击编辑器内的“保存”，下载 `流程图.drawio.svg`。文件包含图形源数据，可用 draw.io 重新打开编辑。
- 不做后台保存，也没有接入数据库或浏览器本地存储；刷新页面会恢复示例，离开前请先保存。
- 编辑器通过 `https://embed.diagrams.net` 的 iframe 加载，需要能够访问该网站。网络异常时页面提供重新连接入口。
- 不需要 API Key，不调用大模型，也不连接 Java 后端。
- 右侧对话栏支持收起、展开、新建对话和停止示例回复。用户消息在右，助手消息在左；收起不会清空消息或输入草稿。
- 输入消息后可点击发送或按 Enter，Shift+Enter 换行，中文输入法选词不会触发发送。聊天回复目前是固定的本地示例，不代表真实智能体结果，也不会修改画布。
- 对话只保存在当前页面内存中，刷新后清空。手机视口下在画布和全宽对话栏之间切换。

## 代码位置

- `src/app/page.tsx`：画布与右侧对话栏的组合、收起与展开控制。
- `src/components/ChatPanel.tsx`：用户/助手消息、输入发送、示例回复、停止和新建对话。
- `src/components/DrawioEditor.tsx`：客户端加载、示例 XML、事件来源校验、保存下载和重试。
- `src/app/globals.css`：工作台布局、手机视口适配和加载状态样式。
- `src/app/layout.tsx`：页面标题、中文语言和全局样式。

`react-drawio` 使用 `1.0.7`，保留原有 Next.js 和 React 版本。未处理原工程已有的依赖安全告警，正式对外部署前需单独检查。

## 构建检查

```powershell
npx tsc --noEmit --incremental false
npm run build
```
