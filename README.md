# 勾勾 gougou

[瀏覽作品](https://gougou.kanta.works/) · [關於勾勾](https://gougou.kanta.works/about/) · [委託資訊](https://gougou.kanta.works/commission/)

勾勾的個人插畫作品集。以 Astro 7、TypeScript 和 Markdown 產生靜態網站，使用 npm 和 GitHub Pages 的建置流程。作品與作者介紹均為靜態內容。管理頁使用獨立的 Google Apps Script 驗證 Telegram 登入、發布作品和管理委託。訪客同意後，新委託可透過 Telegram 私訊指定管理員。設定方式見[啟用與維護](docs/operations.md)。

維護時先看[服務現況](docs/status.md)：集中列出正式服務、收件狀態來源、正在審查的版本及回復方式。產品能力見[產品方向](PRODUCT.md)，有日期與範圍的檢查結果見[驗收紀錄](docs/verification.md)；歷史紀錄不代表目前部署。

## 本機開發

使用 Node.js 22.23.4 以上，GitHub Actions 使用 Node.js 24。在專案根目錄執行以下指令。

```sh
npm ci
npm run dev
```

開啟終端機顯示的網址。要檢查靜態產物時，依序執行下列指令。

```sh
npm test
npm run check
npm run build
npm run test:site
npm run preview
```

靜態網站在 `dist/`。若使用背景模式，可用 `npx astro preview status` 查看網址、`npx astro preview stop` 停止服務。開發模式的對應指令為 `npx astro dev status` 和 `npx astro dev stop`。

## 正式工作桌與委託收件

[委託資料保存與清理](docs/commission-retention.md)說明清理條件、X 刪除申請核實及備援分工。資料不訂固定保存天數，由管理員在用途結束、爭議處理完畢後逐件清理。Telegram 副本、備份與垃圾桶須另外核實。

[啟用與維護指南](docs/operations.md)記錄 Telegram、Google Drive 與 Sheets 的設定及驗收。登入[共用 LanLan Pages 的 Telegram Bot](docs/operations.md#3-與-lanlan-pages-共用-telegram-bot)。勾勾站獨立驗證勾勾和乾太的 Telegram 數字 ID，兩站的登入狀態各自管理。

| 公開建置變數 | 網站行為 |
| --- | --- |
| 兩者皆空 | 純靜態作品站，工作桌停用登入 |
| `PUBLIC_LOGIN_GAS_URL` | 只有 `/admin/` 連接登入服務。作品管理、信箱及委託停用 |
| `PUBLIC_GAS_URL` | 搭配完整版 Apps Script 開放管理，訪客可在開單時透過 `/commission/` 投遞 |

正式站在工作桌切換收件後會自動重新部署。一般推送和作品發布也會在建置時讀取最新開關。訪客看到的委託狀態已寫入靜態 HTML，只有送件時才連線至收件服務。部署進度和重試方式見[日常操作](docs/operations.md#日常操作)。

本機預覽完整版可將 `PUBLIC_GAS_URL` 設為合成網址，並匯出 `COMMISSION_OPEN=true` 和 `COMMISSION_REVISION=1`，再執行建置及網站檢查。省略這兩項時會使用下方 JSON 的預設開關，版本為 0。本機建置不查詢正式服務；離線預覽不要帶入正式網址或私人設定，也不要操作登入或送件。

`PUBLIC_GAS_URL` 和 `PUBLIC_LOGIN_GAS_URL` 只放同一個對外公開的 `/exec` 網址，依部署階段擇一使用。不要在 `PUBLIC_` 變數中填入密鑰。

`npm test` 包含 `npm run build:backend`，會產生 `build/telegram-login/` 登入版和 `build/apps-script/` 完整版。所有 Google Drive 上傳、下載和 Apps Script 都使用「GouGou Pages」。部署順序及工作桌發布所需的最小權限見[作品發布與復原](docs/release.md)。

## 試用作品管理與委託投遞

[規劃和試用步驟](docs/management-plan.md)涵蓋獨立管理頁、Telegram 權限、私人 Drive、收件與作品發布。執行 `npm run prototype`，從本機 `/admin/` 按「模擬 Telegram 登入」，再按「查看委託頁」開啟訪客分頁。請保留兩個分頁，僅使用虛構資料。重整管理頁會清除試用狀態。

原型以 [prototype/astro.config.mjs](prototype/astro.config.mjs) 獨立產生靜態頁面，輸出在 `artifacts/prototype/`。可用 `npm run test:prototype` 檢查草稿、公開預覽、關單與重試。原型不連接 Telegram 或 Google，不可部署至公開環境。未設定服務時可採用下列靜態操作方式。

## 靜態模式下開啟及暫停委託

修改 [src/data/commission.json](src/data/commission.json) 後重新建置。首頁和可分享的 `/commission/` 使用同一份設定。

| 欄位 | 行為 |
| --- | --- |
| `open` | 設為 `false` 時保留「委託資訊」和社群連結，顯示「暫停接單」。改成 `true` 後顯示「開放委託」及詢問入口。 |
| `requestUrl` | 留空時，開放後按鈕連到勾勾的 X 個人頁。填入完整 HTTPS 表單網址則顯示「填寫委託表單」。關閉時不會把表單連結放入網站。 |
| `closedMessage`、`openMessage` | 分別是暫停、開放時顯示的說明。用 `\n` 換行。 |

開關以正式部署的版本為準。本機可執行 `npm run build && npm run test:site` 確認顯示狀態。若使用下方的 GitHub Pages 流程，更新正式分支後會依流程重新部署。靜態模式只提供詢問或表單連結，不會代寄訊息或儲存委託資料。暫停時也要自行確認外部表單是否仍接受先前拿到連結的訪客。

## 社群與 Twitch 直播

在 [site.ts](src/data/site.ts) 維護 Facebook、X 及 Twitch 帳號。桌機頁首和「關於勾勾」提供三個社群入口。窄螢幕頁首保留 Twitch，其他連結可從作者介紹開啟。

[直播狀態](src/scripts/twitch.ts) 由瀏覽器向 `api.ivr.fi` 查詢公開 Twitch 帳號，不需要 Twitch 金鑰。每頁共用查詢，分頁可見時每兩分鐘更新，恢復連線時重查。第三方服務會收到一般網路連線資訊，例如 IP 及頻道帳號。請求不帶 Cookie 或來源頁網址。資料可能有快取延遲。只有回傳指定頻道與明確狀態才顯示「直播中」或「未開台」。逾時、錯誤、資料無法判定或停用 JavaScript 時均保留「看頻道」連結。

## 封面、作者肖像和頁尾

[site.ts](src/data/site.ts) 指定首頁封面 `wave` 和作者肖像 `rest`。[getPortfolio](src/data/works.ts) 先排除草稿，再把這兩張圖留給各自的版位。工作桌仍可管理它們，公開作品集、大圖切換與獨立作品頁則使用其餘作品。換封面時另見[貼紙輪廓與版位說明](DESIGN.md)。

首頁[字標](src/assets/gougou.webp)取自「勾勾字.png」，只去掉四周透明留白，再由 Astro 產生不同尺寸。工作桌沿用 [gougou.svg](public/images/gougou.svg)。

[頁尾](src/components/Footer.astro)「回到頂端」旁的[像素勾勾](public/images/gougou-pixel.gif)會自動循環播放。關閉動畫或偏好減少動態時，顯示[第一格](public/images/gougou-pixel.png)。更換 GIF 時請一併更新靜態圖。

## 以原始檔管理作品

啟用工作桌後，作品請從管理頁更新，避免直接修改檔案造成試算表和網站的公開版本不一致。以下用於初始整理。

每件作品對應一份 Markdown 和一張展示用 WebP。以 [pizza.md](src/content/works/pizza.md) 為例。

```yaml
---
title: '披薩與汽水'
image: '../../assets/works/pizza.webp'
imageAlt: '戴紅色遮陽帽的虎斑角色一手拿披薩、一手捧著飲料，對你眨眼。'
order: 1
---
```

1. 將要展示的圖放入 `src/assets/works/`，建議最長邊 1440px 以內，保留比例和落款。原始大圖或私稿放在版本控制之外。
2. 在 `src/content/works/` 新增同名 Markdown。檔名用短英文和連字號，會成為作品網址的一部分，例如 `/works/pizza/`。更換圖面時保留檔名就能沿用網址。
3. `order` 由小到大排列，若相同則依 ID 排序。標題顯示在作品清單、大圖檢視與瀏覽器頁籤。圖格預覽可裁切，獨立作品頁保留全幅。
4. 未展示的項目可在檔頭加上 `draft: true`。這會排除作品頁與檔頭指定的圖片，前提是其他頁面沒有另行引用。草稿開關不會從 Git 歷史或公開倉庫移除檔案。私人作品不要放入倉庫。
5. 執行建置及檢查。首頁、單張頁、上一張和下一張會自動更新。

## 專案分工

| 修改項目 | 檔案 |
| --- | --- |
| 首頁與對話框 | [src/pages/index.astro](src/pages/index.astro) |
| 作品圖片、排序與草稿 | [src/content.config.ts](src/content.config.ts)、[src/data/works.ts](src/data/works.ts) |
| 工作桌與權限 | [admin.astro](src/pages/admin.astro)、[管理頁操作](src/scripts/admin/)、[登入與通訊](src/services/api.ts)、[Apps Script](backend/apps-script/) |
| 委託投遞 | [RequestForm.astro](src/components/RequestForm.astro)、[commission.ts](src/scripts/commission.ts) |
| 委託狀態與表單 | [commission.json](src/data/commission.json)、[Commission.astro](src/components/Commission.astro) |
| 社群及開台狀態 | [SocialLinks.astro](src/components/SocialLinks.astro)、[twitch.ts](src/scripts/twitch.ts) |
| 作者自介、頭像與站名 | [src/data/site.ts](src/data/site.ts) |
| 導覽、插畫封面與字標 | [Navigation.astro](src/components/Navigation.astro)、[Cover.astro](src/components/Cover.astro)、[gougou.webp](src/assets/gougou.webp) |
| 作品瀏覽與單張頁 | [Gallery.astro](src/components/Gallery.astro)、[Viewer.astro](src/components/Viewer.astro)、[src/scripts/](src/scripts/) |
| 共用版面與樣式 | [BaseLayout.astro](src/layouts/BaseLayout.astro)、[global.css](src/styles/global.css) |
| 建置與本機檢查 | [astro.config.mjs](astro.config.mjs)、[scripts/check-site.mjs](scripts/check-site.mjs) |

## 發布

正式網站為 [gougou.kanta.works](https://gougou.kanta.works/)，GitHub Actions 的 `SITE_URL` 設為 `https://gougou.kanta.works/`。未設定 `SITE_URL` 時會使用根路徑、禁止索引並略過 sitemap。設定後會從完整網址產生站點來源、基底路徑、canonical、分享圖網址及 sitemap。可用保留的範例網域在本機測試子路徑。

```sh
SITE_URL=https://example.org/gougou-pages/ npm run build
npm run test:site
SITE_URL=https://example.org/gougou-pages/ npm run preview
```

[GitHub Pages workflow](.github/workflows/pages.yml) 在 PR 和 main 分支執行檢查。倉庫在 Settings → Pages 選擇 GitHub Actions，並在 Actions 的 Repository variables 設定 `SITE_URL` 為完整正式網址後，main 的推送或手動執行才會發布。未填變數時只檢查與建置。自訂網域由 GitHub Pages 及 Cloudflare DNS 管理，網站強制使用 HTTPS。

[產品方向](PRODUCT.md) · [視覺與素材](DESIGN.md) · [實作與驗收](docs/verification.md) · [工具](docs/development/plugins.md)
