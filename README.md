<p align="center">
  <img src="docs/shiye-header.svg" alt="拾页 · 网文与轻小说阅读器" width="100%">
</p>

<p align="center">
  <a href="https://github.com/permanent-memory/shiye/releases/latest"><img src="https://img.shields.io/github/v/release/permanent-memory/shiye?style=flat-square&color=365b47" alt="最新版本"></a>
  <a href="https://github.com/permanent-memory/shiye/releases/latest"><img src="https://img.shields.io/github/downloads/permanent-memory/shiye/total?style=flat-square&color=b8794c" alt="下载量"></a>
  <a href="https://github.com/permanent-memory/shiye/blob/main/LICENSE"><img src="https://img.shields.io/badge/license-MIT-20382d?style=flat-square" alt="许可证"></a>
  <a href="https://nodejs.org/"><img src="https://img.shields.io/badge/node-%3E%3D18-5f7868?style=flat-square" alt="Node.js 18 或更高版本"></a>
  <a href="https://github.com/permanent-memory/shiye"><img src="https://img.shields.io/github/stars/permanent-memory/shiye?style=flat-square&color=d49a62" alt="GitHub Stars"></a>
</p>

<p align="center"><strong>一个安静的本地小说阅读器，把网文、轻小说、书架和阅读进度放在同一个窗口里。</strong></p>

<p align="center"><a href="https://github.com/permanent-memory/shiye/releases/download/v1.0.0/Shiye-1.0.0-portable.exe">立即下载 Windows 便携版 v1.0.0</a> · <a href="#功能">查看功能</a> · <a href="#本地运行">从源码运行</a></p>

拾页是一款面向 Windows 的本地小说阅读器，提供网文和轻小说两种模式。它把在线书源、本地书籍、书架、阅读进度、书签和离线缓存放在同一个界面里。

项目采用原生 HTML、CSS、JavaScript、Node.js 和 Electron 构建，适合个人使用、学习和继续改造。

## 界面预览

截图来自打包后的真实程序。同一套界面会根据窗口尺寸自动调整书籍网格、筛选栏、底部导航和阅读区域。README 头图与截图中的品牌图标已同步当前 `public/brand-mark.png` 资源。

### 电脑端

![拾页电脑端界面](docs/screenshots/shiye-desktop.png)

### 平板端

![拾页平板端界面](docs/screenshots/shiye-tablet.png)

### 手机端

![拾页手机端界面](docs/screenshots/shiye-mobile.png)

截图说明。电脑端展示五列书籍网格，平板端收紧内容宽度并保留筛选栏，手机端切换为双列书库和底部导航。

### 本次视觉验收

首页、书架、详情页和阅读器均使用打包前的真实浏览器窗口重新检查。下面保留桌面端关键页面，完整的桌面、平板和手机截图位于 [`docs/screenshots/`](docs/screenshots/)。

| 首页 | 书架 | 详情页 | 阅读器 |
| --- | --- | --- | --- |
| ![首页](docs/screenshots/home-desktop-redesign.png) | ![书架](docs/screenshots/shelf-desktop-redesign.png) | ![详情页](docs/screenshots/detail-desktop-redesign.png) | ![阅读器](docs/screenshots/reader-desktop-redesign.png) |

哔哩轻小说封面代理、正文插画和 Liquid Glass 功能层验收截图。![哔哩轻小说封面](docs/screenshots/linovelib-covers-liquid-glass.png) ![哔哩轻小说正文插画](docs/screenshots/linovelib-reader-illustration.png) ![Liquid Glass 首页](docs/screenshots/home-desktop-liquid-glass.png)

本轮微调增加了按钮按压、边缘高光和阅读器工具栏的专门截图。![Liquid Glass 边缘高光](docs/screenshots/home-desktop-liquid-glass-hover.png) ![阅读器工具栏](docs/screenshots/reader-toolbar-glass-check.png)

### 返回、插图和视口布局回归

本轮继续检查了阅读页返回目录、正文插图查看器、视口固定导航和窄边距阅读布局。插图查看器支持点击放大、缩放、关闭和保存。

| 电脑端首页 | 电脑端阅读器 | 插图查看器 | 手机端首页 |
| --- | --- | --- | --- |
| ![本轮电脑端首页](docs/screenshots/fixes-home-desktop.png) | ![本轮电脑端阅读器](docs/screenshots/fixes-reader-desktop.png) | ![插图查看器](docs/screenshots/fixes-reader-image-viewer-desktop.png) | ![本轮手机端首页](docs/screenshots/fixes-home-mobile.png) |

### 完整回归截图

这组截图来自最新源码服务的电脑、平板和手机窗口。阅读器截图专门检查了工具栏自动隐藏、正文宽度、移动端留白和插图查看器。

| 电脑端首页 | 平板端首页 | 手机端首页 |
| --- | --- | --- |
| ![回归电脑端首页](docs/screenshots/audit-home-desktop.png) | ![回归平板端首页](docs/screenshots/audit-home-tablet.png) | ![回归手机端首页](docs/screenshots/audit-home-mobile.png) |

| 电脑端阅读器 | 平板端阅读器 | 手机端阅读器 |
| --- | --- | --- |
| ![回归电脑端阅读器](docs/screenshots/audit-reader-desktop.png) | ![回归平板端阅读器](docs/screenshots/audit-reader-tablet.png) | ![回归手机端阅读器](docs/screenshots/audit-reader-mobile.png) |

![回归插图查看器](docs/screenshots/audit-reader-viewer-desktop.png)

## 功能

- 网文和轻小说双模式
- 可切换轻小说书源
- 搜索、分类发现和多条件筛选
- 五列书籍网格，移动端自动适配
- 书籍详情、章节目录和正文阅读
- 书架、继续阅读和阅读进度记录
- 手动书签、正文位置、书签列表和删除
- TXT、Markdown、HTML、EPUB 和 PDF 本地导入
- 在线书籍整本缓存，支持中断后继续缓存
- 离线打开已缓存书籍和章节
- 字号、字体、行距、阅读宽度、背景和正文颜色设置
- 顶部阅读工具栏自动隐藏
- 书架和书签 JSON 备份
- 自定义书源 JSON 导入和地址检测
- 上游失败重试、最近缓存回退和同类型书源自动切换

## 内置书源

书源配置位于 [`sources/`](sources/) 目录。当前仓库包含网文和轻小说书源配置，具体可用性取决于上游站点的访问状态和页面结构。

书源配置只描述搜索、详情、目录和正文的提取规则，不包含任何书籍内容。

## 快速下载

当前便携版为 v1.0.0。Windows 用户可以直接下载，双击后即可使用，不需要单独安装 Node.js。

[下载 Shiye-1.0.0-portable.exe](https://github.com/permanent-memory/shiye/releases/download/v1.0.0/Shiye-1.0.0-portable.exe)

当前文件 SHA256

`FE60D92D7B04B2A9F394246A49CF4CD20CFB7C63A9BEFE4138EFEA2E11B12B31`

也可以打开 [GitHub Releases](https://github.com/permanent-memory/shiye/releases) 查看当前版本、历史版本和文件校验值。

## 本地运行

需要 Node.js 18 或更高版本。

```powershell
npm install
npm start
```

启动后打开 <http://127.0.0.1:3000>。

服务默认只监听本机地址，不会向局域网暴露接口。

## 运行桌面版

```powershell
npm run desktop
```

桌面版使用 Electron 启动本地服务，并在关闭窗口时回收服务。

## 打包 Windows 便携版

```powershell
npm run desktop:pack
```

输出文件位于：

```text
dist/Shiye-1.0.0-portable.exe
```

`dist/` 属于本地构建产物，默认不会提交到 Git。需要发布安装包时，可以将便携版上传到 GitHub Releases。

## 项目结构

```text
public/             前端页面、阅读器和视觉样式
server.js           本地 HTTP 服务、书源解析和缓存回退
browser.js          Chromium/CDP 浏览器生命周期和验证页面处理
direct-request.js   不使用系统代理的直连请求
electron/           Electron 桌面壳和窗口配置
sources/            内置书源 JSON 配置
```

## 技术说明

- 前端使用原生 HTML、CSS 和 JavaScript，没有引入前端框架
- Liquid Glass 视觉层参考 [`liquid-glass-react`](https://github.com/rdev/liquid-glass-react)，将折射、边缘高光、指针追踪和内容层分离改写为原生 CSS/JavaScript
- HTML 解析使用 Cheerio
- 本地书籍和在线缓存使用 IndexedDB
- 书架、书签、阅读设置和筛选记忆使用浏览器本地存储
- 在线请求有超时、重试、退避等待和 `Retry-After` 处理
- 发现页、搜索、书籍详情和章节正文支持最近缓存回退
- 需要站点验证的书源使用本地 Chromium 浏览器和 CDP
- 桌面应用启用单实例、contextIsolation 和 sandbox，并关闭 nodeIntegration

## API

主要接口如下：

```text
/api/health
/api/sources
/api/search
/api/discover
/api/book
/api/detail
/api/catalog
/api/chapter
/api/image
/api/local/import
/api/sources/test
/api/sources/custom
```

## 隐私与使用边界

拾页不会主动上传书架、书签或阅读进度。在线阅读请求会访问所选择的上游书源，使用者应自行确认访问内容的合法性，并遵守相关站点的使用条款。

本项目不托管、不分发任何书籍内容，仅用于个人学习和技术研究。

## 许可证

MIT，详见 [LICENSE](LICENSE)。
