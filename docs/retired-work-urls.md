# 舊作品網址退役

`/works/wave/` 與 `/works/rest/` 退役，包含不帶尾斜線的形式。兩張圖仍分別用於首頁封面和作者肖像，公開作品集維持另外七件作品；不恢復獨立作品頁，也不將舊網址重導或加入 sitemap。

找不到的網址由 GitHub Pages 提供根目錄的 `404.html`，HTTP 狀態應為 404。沿用「這頁走丟了」和既有「回去看作品」入口，不新增重複按鈕。返回連結、字型、圖示和樣式都必須帶正確基底路徑，停用 JavaScript 仍可返回首頁作品集。

404 使用 `noindex, follow`，不輸出 canonical 或 `og:url`。七件一般作品保留自己的 canonical 與 sitemap 項目。完整九筆來源建置仍為 12 個 HTML 頁面（首頁、關於、委託、管理、404、七件作品），不改變既有頁面計數。

## 離線重跑

使用完整九筆作品來源、既有鎖檔依賴，清空外部服務變數後，以保留範例網域建置。在 PowerShell 執行：

```powershell
$env:PUBLIC_GAS_URL = ''
$env:PUBLIC_LOGIN_GAS_URL = ''
$env:SITE_URL = 'https://example.org/'
npm run build
node scripts/check-retired-works.mjs
$env:SITE_URL = 'https://example.org/gougou-pages/'
npm run build
node scripts/check-retired-works.mjs
```

腳本只啟動綁定 `127.0.0.1` 隨機埠的暫時靜態伺服器，讀取指定建置目錄（預設 `dist`），結束自動關閉。它檢查四種舊網址的真 404、無重導、到達內容、noindex、canonical、sitemap、深層資源與返回入口，以及當次作品的 HTTP 200、全圖和索引；不連線正式站。作品數與部署子路徑由建置產物辨識，不把目前七件作品、九筆來源或十二頁當成未來發布前提；新增、換圖、下架及僅留一件一般作品仍可通過，零件則拒絕。未設定 `SITE_URL` 的離線根路徑建置維持 noindex，無須 sitemap。需要時以 `node scripts/check-retired-works.mjs <建置目錄>` 指定產物。

`npm run test:site` 已在既有檢查後呼叫此檢查，因此公開 CI 會自動執行，無須私人依賴或瀏覽器。它模擬 GitHub Pages 找不到檔案時回傳 `404.html` 的行為，不能證明尚未部署版本的遠端狀態。部署後仍需在核准範圍內核對實際 HTTP 狀態；不得以預覽服務的單頁應用程式 fallback 或 HTTP 200 當成通過。驗收腳本與互動測試不會進入正式網站產物。
