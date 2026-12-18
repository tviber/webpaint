# WebPaint 绘图 CLI

运行要求：Node.js 22.12 或更新版本。从仓库根目录执行一次 `npm ci`。CLI 在本机运行，不启动服务、不访问模型，也不读取 WebPaint 的浏览器数据。

```sh
node cli/webpaint.mjs --help
node cli/webpaint.mjs schema
node cli/webpaint.mjs validate drawing.json
node cli/webpaint.mjs render cli/example.json -o preview.png
node cli/webpaint.mjs render drawing.json -o preview.svg
```

可用仓库自带的 [示例](../cli/example.json) 试跑；画自己的图时，把输入换成 `drawing.json`。也可以用 `npm run webpaint -- <命令>`。从标准输入读取时，把输入文件换成 `-`。PNG 用于让 Codex 查看预览，SVG 便于在其他绘图工具里打开。重新生成前可换一个输出文件名。对于中文等文字，PNG 预览依赖机器上可用的字体；WebPaint 导入 JSON 时使用浏览器的字体，因此两端的字形和字距可能略有不同。

## 给本机 Codex 的工作流

1. 给 Codex 一张参考图。如果要延续已有作品，在 WebPaint 使用「文件 → 下载 PNG」或先框选，再用「文件 → 下载选区 PNG」。
2. 让 Codex 先运行 `node cli/webpaint.mjs schema`，按格式写 `drawing.json`，再渲染 PNG、查看实际图片并调整 JSON。
3. 在 WebPaint 选择「文件 → 导入绘图 JSON」，或将 JSON 拖到画布。若有选区，导入从选区左上角开始；否则从画布左上角开始。导入后可把整个选区拖到合适位置，一次撤销整次导入。也可通过「插入图片到画布」导入 CLI 渲染出的 PNG。
4. 导入 JSON 会把图形落成可编辑的画布像素，同时保留能辨认的文字元数据。想继续按结构改图，请保留原始 JSON。

给 Codex 的最短指令：

> 先读取 WebPaint CLI 的 schema，写出 `drawing.json`，渲染成 PNG，查看图片并修正排版。最终保留 JSON 和 PNG。我会把 JSON 导入 WebPaint。

## 文件示例

```json
{
  "version": 1,
  "width": 320,
  "height": 150,
  "background": null,
  "commands": [
    {"kind":"rect","x1":16,"y1":20,"x2":145,"y2":80,"stroke":"#3158da","width":3,"fill":"#eff5ff"},
    {"kind":"text","x":31,"y":38,"text":"开始","color":"#182334","size":20},
    {"kind":"arrow","x1":145,"y1":50,"x2":270,"y2":50,"stroke":"#3158da","width":3}
  ]
}
```

坐标是从左上角开始的像素。叠画时用 `"background": null`，避免白底盖住已有画面。命令按数组顺序绘制；不支持导入 SVG 指令、任意代码或远程资源。

## 命令设计

沿用 [Mermaid CLI](https://github.com/mermaid-js/mermaid-cli) 的「结构化文本进、图片出」和 [ImageMagick identify](https://imagemagick.org/identify/) 的单独检查步骤。这里只做文件交接：本机 Agent 负责反复修改，网页不需要连入你电脑，也不需要安装 MCP 服务。
