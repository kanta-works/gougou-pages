# gougou-pages 驗收記錄

## 2026-12-28 至 29 日 P1 隔離收件驗收

基線為 `8aa46b6`，加上本次 P1 變更。使用完整來源副本，保留 9 件作品。舊紀錄停留在 12 月 19 日，不能代替本版驗收。本次僅驗證合成環境，不查核正式部署狀態。

環境為 Windows、Node 24.11.0、npm 11.6.2。依鎖檔使用既有依賴。副本不含正式變數、憑證或私人資料。Apps Script 使用專案打包產物。Google、OIDC 和 Telegram 使用記憶體替身，GitHub 派送由本機替身攔截。

[新增整合測試](../tests/commission-integration.test.mjs)共 8 項。沿用既有測試的 Google 服務替身方式，執行正式登入、權限、資料表、附件及通知程式。兩個虛構身分各自取得工作階段並更新案件。第三個身分被拒絕，無法讀取私人內容。通知只指定其中一人，管理權不代表訂閱通知。

| 案例 | 隔離結果 |
| --- | --- |
| 無圖與有圖 | 畫面顯示回執。每件只有一列與一次通知。有圖時核對私人目錄、收件歸屬及完整位元組。 |
| 剛好 5 MiB | 有效 PNG 經解碼驗證。畫面送件成功，儲存與通知附件保留原始內容。 |
| 超過 1 byte | 前端阻止送出。直接呼叫正式收件入口亦回覆 `VALIDATION`，不建列、不建檔、不通知。 |
| 未同意 | 瀏覽器必填驗證阻止送出。服務端也拒收，不留下委託或附件。 |
| 回應遺失後重送 | 第一次已保存，畫面提示重試。相同請求再次取得原回執，不重建資料或重發通知。 |
| 填寫途中關單 | 回覆 `CLOSED`。畫面保留原內容並提示尚未送出，不建立附件或資料列。 |
| 上傳途中關單 | 回覆 `CLOSED`。暫存附件移到垃圾桶，不建立收件列，不影響其他案件。 |
| 通知失敗 | 畫面仍顯示成功回執。原件與圖片保留，通知狀態為 `failed`，重試不再通知。 |
| 安全清理 | 分享狀態異常時拒絕刪除。正常清理只刪目標資料列並將其附件移到垃圾桶。其他案件可讀，原請求不能復活。 |

使用 Orca 內建瀏覽器操作實際建置 HTML 與正式表單、工作桌腳本。桌機為 1280 × 900，手機模擬為 390 × 844。瀏覽器到 Apps Script 的 iframe 與彈出視窗傳輸由本機 HTTP 替身代替。登入仍經正式 OIDC 驗證、票證交換及權限判斷。正式跨來源傳輸另由既有 `auth.test.mjs` 驗證，未宣稱已完成真實 Telegram 登入或 Google 授權。

驗收矩陣、畫面截圖與機器可讀摘要保留於獨立暫存目錄，不加入公開 Git。未使用原型測試作為正式整合證據。Google 配額、真實瀏覽器跨來源部署及 Telegram 副本撤回不在本次範圍。垃圾桶與備份的後續清理仍依[保存與清理規則](commission-retention.md)核實。

精準測試共 65 項通過，包含既有登入、收件與儲存 54 項，P1 告知 3 項，以及新增整合 8 項。瀏覽器矩陣有 14 個通過的檢查點。逐案沒有應用程式主控台錯誤。`npm run check` 檢查 64 個檔案，沒有錯誤或警告。建置成功，產生 12 頁。

整合時另外核對開單與關單產物。開單 HTML 的三段告知完整，同意欄必填且未預勾。關單 HTML 沒有表單。測試工具沒有進入網站產物。本機伺服器的 12 項存取檢查通過，拒絕跨來源、錯誤 Host、未列入清單的模組與目錄外檔案，錯誤回應不透露本機路徑。

### 重跑方式

先建立完整來源隔離副本，排除 `.local`、`.env`、`.clasp.json` 與既有建置產物。只將 `PUBLIC_GAS_URL` 設為合成網址 `https://script.google.com/macros/s/isolated/exec`，開關使用 `COMMISSION_OPEN=true` 和 `COMMISSION_REVISION=1`。不要複製正式環境變數。依序執行以下指令。

```sh
npm run build:backend
node --test --test-concurrency=1 tests/commission-integration.test.mjs
node --test --test-concurrency=1 tests/auth.test.mjs tests/requests.test.mjs tests/service.test.mjs tests/commission-retention.test.mjs
npm run check
npm run build
```

啟動本機替身時執行 `node tests/helpers/commission-browser-server.mjs`。它只監聽 loopback，瀏覽器頁面限制為同來源資源。在 Orca 建立專用分頁後，執行 `node tests/helpers/commission-browser-check.mjs PAGE_ID EVIDENCE_DIRECTORY`。證據目錄必須位於公開倉庫之外。腳本操作實際表單及管理對話框，逐案斷言畫面、資料列、附件與通知結果。完成後停止測試伺服器。

完整 `npm test` 共 73 項，71 項通過。其餘兩項為既知 Windows `EBUSY` 檔案鎖與 `EPERM` symlink 差異。`npm run test:site` 仍在既有路徑分隔檢查失敗。本次保留這些限制，未修改 P2 程式或略過失敗案例。

## 2026-12-19 Apps Script 回呼與專案目錄

- 在「GouGou Pages」建立私人獨立指令碼，確認只有擁有者有權編輯。專案設定已加入 `PROJECT_FOLDER_ID` 與 `WEB_APP_URL`。本機的 `.clasp.json` 與 `.local/deployment.json` 均由 Git 忽略。
- 首版回呼已部署，匿名 HTTPS 請求回傳 HTTP 200，頁面顯示「勾勾的工作桌」與尚未開放登入的提示。登入版程式和資訊清單另已上傳，重新開啟編輯器比對一致。未設定 Telegram 憑證和管理員 ID，也沒有變更 LanLan Pages 或 BotFather。
- 重新開啟「管理部署作業」確認登入版第 2 版已在原部署生效。部署 ID 和完整 `/exec` 網址均與本機紀錄相同，程式碼與 `build/telegram-login/Code.gs` 一致。Apps Script 總覽及 Google 帳號的「連結的應用程式」都只有「連線至外部服務」（`script.external_request`），沒有授予 Drive、Sheets 或觸發器權限。
- 以匿名請求驗證同一正式網址。GET 回傳 HTTP 200 並提示尚未開放。POST 的 `auth.session` 缺少憑證時回傳 `AUTH`，`commission.status` 回傳 `CONFIG` 和「目前只提供登入服務。」。未使用真實 Telegram 帳號登入。
- `npm test` 32 項通過。登入版不含試算表與 Drive 服務。完整版以模擬資料驗證指定目錄初始化、移出或意外分享時拒絕操作、直接在子目錄建立試算表，以及建立中斷後重試。沒有在正式帳號執行私人資料初始化。
- `npm run check` 檢查 55 個檔案，沒有錯誤或警告。`npm run build` 和 `npm run test:site` 驗證 14 頁及 9 件作品。

## 2026-12-18 與 LanLan Pages 共用 Telegram Bot

- `npm test` 共 27 項通過。新增 3 項測試，以相同的模擬 OIDC 憑證、不同回呼網址、名單與獨立快取，驗證登入請求、nonce、票證及工作階段無法跨站使用。只撤銷一站的管理權不會使另一站登出。
- 檢查 `checkTelegramLogin_` 只列出公開資訊，會攔下誤填的部署網址、Bot Token、無效名單和用 Client Secret 兼作工作階段密鑰的設定。
- `npm run check` 沒有錯誤或警告，`npm run build` 和 `npm run test:site` 通過，共 14 頁與 9 件作品。
- 此次只在本機執行，沒有讀取 LanLan 的私密憑證、修改 BotFather 或部署 Apps Script。仍需使用實際的 Bot 和帳號完成[兩站登入驗收](operations.md#3-與-lanlan-pages-共用-telegram-bot)。

## 2026-12-18 工作桌與收件版

- 在乾淨副本執行 npm ci、npm test、npm run test:prototype、npm run check、npm run build 和 npm run test:site。24 項正式功能測試和 6 項原型測試通過。根路徑靜態模式和設定服務的子路徑模式各有 14 頁及 9 件作品。管理頁禁止索引，未出現在 sitemap。
- 驗證 Telegram OIDC 簽章、簽章遭修改、票證重放、過期、名單撤權、跨來源通訊、重複初始化與私人資料夾權限。執行自動化測試的金鑰是暫時產生的虛構測試資料。
- Chrome 桌機 1440 × 900 和手機 390 × 844 透過 Playwright 及隔離的跨來源 iframe、彈出視窗驗證登入、草稿、發布和下架、暫停及開放、附件、狀態變更、回覆中斷後重試和登出。修正長編號擠壓關閉鈕後複測通過。
- 以暫存 Git 倉庫驗證一件作品的新增、改名、下架，重新檢查 10、10、9 件作品的建置結果。腳本核對變更限於核准的 Markdown 和 WebP，並檢查重試與公開版本回報。
- 雲端服務由本機替身模擬，尚未用真實帳號、Apps Script 授權、Google 服務配額與 Pages 發布驗收。實際啟用順序見[操作指南](operations.md)。

## 2026-12-18 委託與社群版歷史紀錄

## 建置檢查

在專案根目錄執行 `npm ci`、`npm run check`、`npm run build`、`npm run test:site`。本版通過型別檢查及靜態檢查，輸出首頁、關於、委託、九個作品頁與 404，共 13 頁。

[靜態檢查](../scripts/check-site.mjs) 驗證頁面標題、描述、連結、圖片各尺寸、作品順序、上下張循環、封面與原畫是否一致、排列按鈕的初始狀態、未引用的展示圖、頁尾圖條、字型授權及索引資訊。未指定網址時輸出 noindex。另以 `SITE_URL=https://example.org/gougou-pages/` 建置，確認分享網址、sitemap、字型和前端資源可用於專案子路徑。

在先前的封面版本中，曾用隔離副本建置九件作品，再同時將封面 `wave` 和肖像 `rest` 設為草稿。重建後只剩七件作品、共十頁，首頁、關於和輸出目錄均未留下這兩件作品的展示檔或縮圖。

## 瀏覽器檢查

以 Playwright 操作本機 Chrome，根路徑檢查 320 × 640、390 × 844、768 × 1024、844 × 390、1440 × 900、1920 × 1080。另以 390 × 844、1440 × 900 驗證 `/gougou-pages/` 子路徑。

| 位置 | 驗證內容 |
| --- | --- |
| 委託 | 在根目錄驗證暫停狀態，另在隔離副本驗證開放時顯示 X 詢問入口。以測試用 HTTPS 網址確認可切換成表單，再關閉確認輸出不含表單網址。 |
| 社群 | 桌機與手機驗證 Facebook、X 和 Twitch 連結、導覽、關於和委託的獨立頁面及無 JavaScript 操作。 |
| 開台狀態 | 實際查詢勾勾帳號取得未開台回應。模擬直播中、頻道不符、空陣列、無效 JSON 與 HTTP 503，確認各入口顯示同步。測過兩分鐘刷新、背景暫停、回到分頁與斷線後恢復。 |
| 封面和首頁 | 封面打開「揮揮手」，關於肖像成功載入，頁尾可返回頂端。 |
| 圖格和清單 | 切換後實際欄數、按鈕選取狀態和畫作順序一致。檢查窄螢幕導覽和封面上下排列，以及九張作品在最後兩排的配置。 |
| 作品 | 大圖和作品標題同步，完整顯示原圖。左右鍵、上一張與下一張、首尾循環、手機模擬左右滑動皆通過。 |
| 瀏覽歷史 | 上一頁、下一頁、Esc、關閉、焦點與捲動位置復原。直接載入作品網址及關於頁亦可返回。 |
| 無 JavaScript | 排列按鈕隱藏，封面、作品、換圖及作者介紹連結正常，錯誤網址可回首頁。 |
| 資源載入 | 受測畫面無橫向溢出、資源載入失敗、主控台錯誤或警告。 |

手機測試採用瀏覽器模擬，尚未在實機 Safari 驗證。未對外執行 GitHub Actions、網域或 HTTPS 發布。
