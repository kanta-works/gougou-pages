# 作品集瀏覽器回歸

操作路徑：首頁作品集 → 圖格／清單 → 開啟作品 → 鍵盤或左右滑動換圖 → 關閉或返回 → 原作品與捲動位置；另驗證直接作品網址及退役網址的 404 返回入口。

## 隔離環境與重跑

使用完整九筆公開作品來源建置，封面、肖像及七件一般作品都要保留。以保留範例網域設定 `SITE_URL`，先完成[舊網址檢查](retired-work-urls.md)。不讀私人設定、不連線真實後端、不登入或送件。

`tests/helpers/gallery-browser-check.mjs` 使用既有 Playwright 套件，依序啟動 Chromium 和 WebKit，不自動安裝任何套件。執行前將 `QA_PLAYWRIGHT_MODULE` 設為該套件 `index.mjs` 的絕對路徑；選用 `PLAYWRIGHT_BROWSERS_PATH` 指定隔離快取，`QA_CHROMIUM_EXECUTABLE` 指定相符版本的既有 Chromium。缺少引擎時先記錄缺口，取得同意後才能下載相符官方引擎。

```powershell
node scripts/check-retired-works.mjs
node tests/helpers/gallery-browser-check.mjs dist "$env:TEMP/gallery-qa-root"
```

子路徑版本需以 `SITE_URL=https://example.org/gougou-pages/` 重新建置後執行：

```powershell
node scripts/check-retired-works.mjs
node tests/helpers/gallery-browser-check.mjs dist "$env:TEMP/gallery-qa-sub" /gougou-pages/
```

另在隔離建置中設定合成服務網址 `PUBLIC_GAS_URL=https://script.google.com/macros/s/isolated/exec`、`COMMISSION_OPEN=true`、`COMMISSION_REVISION=5`，重跑根路徑矩陣，才算涵蓋開單表單的無 JavaScript 防誤送。這些值只用於建置測試；瀏覽器攔截所有非本機請求，使用合成回應，不能將測試產物部署出去。

腳本只提供記憶體中的靜態建置檔，綁定 `127.0.0.1` 的隨機埠。使用全新瀏覽器 context、原始亮色、不載入深色外掛，關閉 service worker。結束時關閉自己的 context、瀏覽器與伺服器，並寫出 `results.json`、各尺寸的網路／主控台紀錄及 PNG；任何案例失敗會以非零狀態結束。證據目錄必須放在倉庫外，不提交原始報告與截圖。

## 驗收矩陣

兩個引擎各測 320 × 640、390 × 844、1440 × 900 CSS 像素。無 JavaScript 的 context 高度統一為 844。每輪在私有驗收紀錄填入實際引擎版本、尺寸、步驟、預期與結果，不能只記錄「建置通過」。

| 操作                           | 預期與直接證據                                                                                                                                                       |
| ------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 載入首頁、圖格切清單           | 七個作品連結，排列與 `aria-pressed` 同步；URL、title、可讀 DOM、截圖、無框架 overlay、無水平溢出。                                                                   |
| 聚焦第一件、Enter、Tab、方向鍵 | 開啟對話框；Tab 可到上一張、下一張；左右鍵換圖且標題、序號與 URL 同步，只增加一次歷程。瀏覽器工具列暫時取得焦點可以接受，但背景頁面不得取得焦點。                    |
| Esc、瀏覽器返回／前進、關閉    | 對話框狀態跟隨歷程，回到原圖的焦點與捲動位置，不必逐張返回。                                                                                                         |
| 七件作品直接網址               | HTTP 200、全圖載入、正確作品順序與返回錨點；Esc 可從獨立頁返回作品。                                                                                                 |
| 水平與垂直手勢                 | 左右 touchstart／touchend 可換圖，垂直手勢不換圖；關閉後頁面仍可捲動。共用腳本使用合成觸控事件及滾輪，屬手勢邏輯測試，不能聲稱已驗證實體觸控或 WebKit 原生觸控捲動。 |
| 200% 文字                      | 將每個 HTML 元素的實際字級加倍，不縮小 viewport、不使用 Safari UA 偽裝。清單、導覽與排列控制可換行，無遮擋或水平溢出；仍可開圖與關閉。                               |
| 減少動態                       | 媒體偏好為 reduce，無正在播放的 Web Animations，頁尾顯示靜態 PNG，不顯示 GIF。                                                                                       |
| 原配色與對比                   | 正文、描述、大圖文字對背景至少 4.5:1；排列圖示與焦點至少 3:1。保留計算值與未受深色外掛影響的截圖；這是指定元件檢查，不代表完整 WCAG 稽核。                           |
| 停用 JavaScript                | 排列按鈕隱藏，但作品、下一張、返回與四種舊網址仍可使用；合成開單表單顯示 noscript，欄位與送出鈕 disabled，鍵盤操作不送件、無外連。                                   |
| 四種退役網址                   | `/works/wave`、`/works/wave/`、`/works/rest`、`/works/rest/` 真 404、不重導；noindex、無 canonical、圖片與返回入口正常。                                             |
| 網路與主控台                   | 沒有非預期 4xx/5xx、例外或資源錯誤。404 文件本身及瀏覽器導頁取消事件另記錄；外部直播查詢只回傳合成資料。                                                             |

## 維護重點與限制

導覽列與作品集標題容許換行，以支援文字放大；排列控制隨字級保留足夠空間。大圖的三個連結明訂 `tabindex="0"`，讓 WebKit 預設鍵盤模式也能逐一選取，保留原生連結與無 JavaScript 導覽。開啟對話框前會聚焦來源連結且不捲動，讓 WebKit 的滑鼠或觸控操作關閉後也能回復原連結焦點。

Playwright WebKit 是 WebKit 引擎測試，不是 Safari 真機。iPhone 尺寸、觸控模擬或 Safari UA 不能取代真機驗收；iOS 的原生觸控捲動、縮放、瀏覽器工具列、VoiceOver，以及實際 GitHub Pages 回應仍需另行核准驗證。若需補驗原生觸控，Chromium 可用 CDP `Input.dispatchTouchEvent` 記錄可信任事件、換圖 URL 和垂直捲動量；WebKit 的合成事件結果不可冒充同等證據。

此獨立矩陣不更改套件或 workflow，也不取代原本的型別、單元與網站檢查。整合時可將它接在隔離建置後；沒有可用瀏覽器的執行環境須明確列為未驗。
