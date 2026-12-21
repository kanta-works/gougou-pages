# gougou-pages 的設計與開發工具

這個專案的工作從作者的圖開始，先確認角色和作品的關係，再用能互動的本機稿決定版面與比例。建議把這三個步驟分開。

| 工作 | 工具 | 這個專案的用法 |
| --- | --- | --- |
| 看方向 | [Product Design](https://github.com/openai/plugins/tree/main/plugins/product-design) | 先讀 PRODUCT.md、DESIGN.md 和素材規格。比較封面構圖或圖格裁切時，一次只改一項。需要複查現有畫面時，使用 audit 或 design-qa。 |
| 版面與視覺 | Frontend Design、ImageGen、Astro 圖片處理 | 封面使用作者的插畫與日文字標，貼紙輪廓用 SVG 描繪。大圖保留完整比例與手寫贈字。 |
| 實作與驗收 | [Build Web Apps](https://github.com/openai/plugins/tree/main/plugins/build-web-apps)、Browser | 用 frontend-testing-debugging 看實際渲染與操作。正式站以 Astro 建置，使用原生 DOM 事件和 CSS 動畫。 |

## 專案設定

本機 `.codex/config.toml` 記錄桌面版使用的外掛 ID，這個檔案不會公開。桌面版對應的 OpenAI 來源是 `openai-curated-remote`。既有終端機 CLI 可能列出 `openai-curated`。同名外掛應依實際使用的客戶端檢核，勿直接複製其他專案舊的 `@personal` 設定。專案設定並不代替安裝及連線授權。

若在新對話開始規劃，直接以 gougou-pages 為工作目錄，先讀此專案說明。以本機檔案保存這個案子的作品及決策，避免混入其他作者的通用設計偏好。工具來源與使用方式可對照 [OpenAI 外掛目錄](https://github.com/openai/plugins)及[官方外掛文件](https://learn.chatgpt.com/docs/plugins)。

## 暫時用不到的工具

目前沒有 Figma 元件庫或設計交接需求。頁尾像素動畫直接使用作者提供的透明 GIF，靜態版取第一格。Figma、Game Studio、Remotion 與行銷圖製作工具等有對應工作再加。這次也不需要登入私人雲端硬碟、串接 GitHub 寫入或設定後端。
