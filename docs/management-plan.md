# 勾勾的工作桌與委託投遞

2026-12-18 · 原始規劃與原型試用紀錄

**目前進度**　正式程式已完成本機驗證，管理員指定為勾勾和乾太，勾勾專屬的 Apps Script 回呼已部署，登入與收件尚未啟用。下文保留規劃時的建議與選項。實際架構、服務設定與限制以[啟用指南](operations.md)和[作品發布](release.md)為準。

**採用獨立靜態管理頁 `/admin/`。** 勾勾在同一頁管理作品、開關委託、讀取來信。訪客在 `/commission/` 填寫需求。網站維持 Astro 和 GitHub Pages。正式版建議用 Google Apps Script 按需驗證 Telegram 身分、讀寫私人 Google 試算表及 Drive，免自架常駐伺服器。

三個動作各有明確的完成時間。**存草稿只給作者看，發布要等站點更新成功，委託開關儲存後就生效。** 收到委託只代表收到需求，接不接案由勾勾另外決定。

## 先用本機試一次

在專案根目錄執行 `npm run prototype`，開啟終端機所示本機網址的 `/admin/`，預設為 [本機管理頁](http://127.0.0.1:4377/admin/)。請使用虛構資料。

| 操作 | 應看到的結果 |
| --- | --- |
| 按「模擬 Telegram 登入」，點第一張圖，改名後存草稿 | 工作桌出現「有未發布變更」。切到「預覽公開作品」仍可看到舊標題。 |
| 「回到編輯」後開同一件作品，按「模擬發布」 | 公開預覽才顯示新標題。也可以新增作品、換圖、調整順序或下架成草稿。 |
| 點「查看委託頁」並保留兩個分頁，回管理頁開放委託 | 訪客頁從暫停接單切換成可填表。 |
| 「填入範例」後選填參考圖，按「確認內容」。回管理頁暫停接單 | 原本填好的內容留在訪客頁，送出按鈕停用。 |
| 重新開放，按「送出委託」 | 訪客取得模擬編號，勾勾在「委託信箱」看到同一編號、內容及附件，可更新處理狀態。 |
| 結束試用或重整管理頁 | 清除模擬作品變更、收件與開關。重新試填時從新管理頁再開訪客頁。 |

[原型](../prototype/)是獨立的 Astro 靜態建置，輸出至 `artifacts/prototype/`，只使用同一瀏覽器的分頁通訊和記憶體。示範按鈕沒有驗證身分，請勿把試用產物部署到公開站。正式 `npm run build` 只發布 `dist/`，沒有這些模擬功能。原站目前仍用 [commission.json](../src/data/commission.json) 設定，預設暫停。尚未建立任何雲端資料、傳送通知或發布網站。

---

## 正式版使用流程

### 1. 從 Telegram 登入工作桌

- 勾勾可以把 `/admin/` 加入書籤。首頁原有導覽和頁尾維持原樣。管理頁可直接開啟，未登入只呈現登入選項，不載入草稿、委託或附件。排除 sitemap、搜尋索引和流量分析。
- 只有管理員使用 Telegram。訪客看圖和投件免登入。勾勾及乾太的數字 ID 登錄至允許名單後，兩人均可管理作品、開關與委託信箱。
- 正式的 Telegram 登入和發布、收件功能均以雲端回覆為準。離開管理頁後，訪客仍能投遞。服務逾時或憑證過期時清除私人畫面，提示重新登入。

### 2. 更新作品

「新增作品」或點既有縮圖 → 選展示圖 → 填作品名稱、圖片描述與展示順序 → 存為私人草稿 → 預覽 → 發布。

- 編輯已上線作品時保留原 ID 和網址。新作產生固定、唯一的英文短 ID。更改標題不改網址。沿用 [getWorks](../src/data/works.ts) 依 `order` 由小到大、同序依 ID 排列。以目前九件作品為基準，匯入前核對作者同意公開的範圍。
- 作品可只改文字、單獨換圖或下架。下架保留私人紀錄，從新版作品格、單張頁、相鄰連結及 sitemap 一起移除。至少保留一件可展示的作品。下架無法撤回既有的 Git 歷史或他人已保存的副本。
- `wave` 的[封面剪裁](../src/components/WaveSticker.astro)綁定原圖，原型只改文字和順序。正式版換圖另調剪裁。`rest` 同時作為作者肖像，兩者下架前先預覽封面或自介的變化。
- 畫面區分「草稿、待發布、發布中、已上線、發布失敗」。失敗保留原站與草稿，允許按相同工作識別碼重試。不能只因為存入 Drive 就顯示已上線。

### 3. 決定何時收件

管理頁頂端常駐顯示狀態，使用「開放委託」和「暫停接單」兩個明確動詞。成功後更新顯示，不能只在瀏覽器翻轉布林值。若兩人同時修改，第二人看到最新狀態，確認後再操作。

| 情況 | 首頁與訪客頁的行為 |
| --- | --- |
| 暫停 | 保留信封和社群，隱藏新表單。已收件照常處理。 |
| 開放 | 首頁開放填表入口，連到獨立的委託頁。直接進委託頁也可填寫。 |
| 填到一半暫停 | 保留分頁內的文字與參考圖，顯示原因並停用送出。再次開放後可繼續。 |
| 無法確認、停用 JavaScript 或服務額度用盡 | 可看作品與社群，暫停新投遞，提供重查。不得退回已過期的外部表單。 |

正式接上服務後，[導覽](../src/components/Navigation.astro)、[首頁彈窗](../src/components/Commission.astro)和[獨立頁](../src/pages/commission.astro)讀同一狀態。進站、開啟委託、分頁恢復顯示時重查，表單可見期間建議每 60 秒刷新。送出當下再由 Apps Script 核對一次。首頁彈窗本來會改寫網址，填表入口須完整載入獨立頁。分享摘要使用中性文案。遠端模式沿用 JSON 的說明文字，停用靜態 `open` 與外連入口，避免兩個收件來源。

### 4. 填寫需求與回覆

首版建議必填暱稱、聯絡方式和需求，選填一張參考圖。原型試用上限分別為 40、120、1500 字和 5 MiB，圖片接受 JPG、PNG、WebP。這些是試用設定，還能調整。正式收件前清楚說明資料用途、可讀取人員、保存期間和刪除管道。

1. 訪客先確認文字與圖片，再按「送出委託」。可在確認畫面返回修改。保留草稿於當前分頁，不放進網址或瀏覽器長期儲存。
2. 寫入成功後給隨機收件編號與「已收到需求，請等候勾勾聯絡」。沒有查詢公開訂單的入口。編號不能拿來下載參考圖。
3. 勾勾在私人信箱查看內容及附件，依情況標示「待查看、洽談中、已接案、已婉拒」，用對方填的聯絡方式回覆。切換狀態不會代發訊息。
4. 同意 Telegram 傳送方式的新件，入庫後由 Bot 私訊本站指定管理員。收件身分、附件傳送與失敗處理見[啟用指南](operations.md)。價目、額度、交期、收款和進度公開留待有需求時再設計。這一版不預先承諾價格或檔期。

## 儲存與權限設計

| 位置 | 唯一用途 | 禁止放入 |
| --- | --- | --- |
| 靜態站與公開版本庫 | 核准展示的 WebP、最少量作品文字與版面 | 私稿、原始大圖、收件資料、密鑰、模擬登入 |
| 專用私人 Google 試算表 | `Settings` 收件狀態和版本、`Works` 公開及草稿版本、`PublishJobs` 發布狀態、`Requests` 私人投遞、`History` 操作紀錄 | 整張圖片、登入憑證、可公開列舉的委託清單 |
| 私人 Drive 的作品暫存區 | 草稿圖片及已發布作品的私人來源圖 | 訪客附件或 Telegram 密鑰 |
| 私人 Drive 的委託附件區 | 按委託識別碼分開的參考圖，只有授權管理請求能取回 | 網站可直接開啟的分享連結 |
| Apps Script 專案屬性 | 專用服務設定、允許名單、Telegram 與發布憑證 | 對外回傳的設定清單 |

專案的 Google Drive 檔案及 Apps Script 一律放在「GouGou Pages」，測試和正式資料分開。不沿用作者分享的作品集資料夾或 lanlan 的檔案、帳號與部署。[Drive 權限預設會向下繼承](https://developers.google.com/workspace/drive/api/guides/manage-sharing)，需用未授權帳號實測不能開啟。Apps Script 與試算表編輯者也要限制，避免繞過站內權限。試算表以 [RAW 模式](https://developers.google.com/workspace/sheets/api/reference/rest/v4/ValueInputOption)寫入不受信任文字，畫面用純文字顯示。

保留已發布作品的私圖以供下架後重新發布。每日清理只處理超過 24 小時且無任何公開版本或草稿引用的暫存圖。未送完的附件建議逾 24 小時後清理。已送出的參考圖和聯絡資料要另訂保存與刪除期限，不能跟發布暫存一起刪。原畫備份由作者自行留存。匯出或移轉時以作品 ID 和收件編號關聯資料，先核對數量與檔案雜湊再清理。

## 開發交接

### 參考 lanlan-pages 的範圍

| 參考位置 | 勾勾的做法 |
| --- | --- |
| `backend/apps-script/Auth.gs`、`Bridge.gs`、`src/features/orders/bridge.js` | 參照登入回呼、一次性票證、Html Service 通訊。重新設定本站允許來源、固定回程和管理員。 |
| `backend/apps-script/Attachments.gs`、`Orders.gs` 和 `src/features/commission/submission.js` | 沿用私人檔案與重試原則。lanlan 的收件開關在指令碼屬性，勾勾需另外開發可讀狀態與受權限保護的修改功能。 |
| `docs/development/artwork-service.md`、`Artworks.gs`、`scripts/artwork-worker.mjs` | 保留草稿、發布、站點驗收三個階段。沿用勾勾現有 main 發布流程，省去雙分支同步、報價、收益和 Trello。 |

### 身分與通訊

- 使用[Telegram Login 的 OIDC 流程](https://core.telegram.org/bots/telegram-login)。依[共用 Bot 操作步驟](operations.md#3-與-lanlan-pages-共用-telegram-bot)，在 LanLan Pages 原 Bot 的 Allowed URLs 追加勾勾的 `/exec`，保留既有回呼。兩站共用 OIDC Client ID 和 Client Secret，各自維護 Apps Script 專案、工作階段密鑰與管理員名單。只請求 `openid profile`。登入以一次性 `state`、`nonce`、PKCE S256 和發起瀏覽器綁定。Apps Script 交換授權碼，使用經審核的函式庫和 Telegram JWKS 驗證簽章、允許的演算法、`iss`、`aud`、`exp` 與 `nonce`。以驗證後的 `id` 比對數字名單，不以暱稱或 `sub` 替代。
- 使用[以專案擁有者身分執行的 Apps Script Web App](https://developers.google.com/apps-script/guides/web)，所有管理動作在服務端查驗短效工作階段、期限和當前名單。回呼交換一次性票證，瀏覽器只在記憶體保留短效憑證。登出撤銷，名單移除後下一次讀寫即拒絕。登入、通知和作品發布各自獨立授權。
- 正式頁以 Html Service 搭配 [google.script.run](https://developers.google.com/apps-script/guides/html/communication) 回傳明確結果。雙向核對來源、視窗、隨機通道和請求識別碼。跨站傳輸不帶長效密鑰。公開路徑絕不接受任意檔案 ID 或讀取試算表。禁止把完整請求、聯絡資料和憑證印到紀錄。

### 建議的操作契約

| 誰能用 | 動作 | 驗證與結果 |
| --- | --- | --- |
| 訪客 | `commission.status` | 僅回傳 `open` 與 `revision`。讀取失敗視為未知。 |
| 訪客 | `requests.submit` | 隨機 `requestId`、文字、選填圖片與資料用途同意。只有同時提供 `telegramConsent: true` 的新件可發送通知。成功只回收件編號。 |
| 管理員 | `admin.commission.set` | 傳目標 `open` 和 `expectedRevision`，比對後更新版本。過期回傳衝突，重新載入。 |
| 管理員 | `admin.requests.list/get/update` | 分頁摘要、單筆詳情、處理狀態。取圖須核對附件隸屬該委託。 |
| 管理員 | `admin.requests.delete` | 只接受 `receipt` 和 `revision`。核對版本、檔案歸屬與內容後，將該筆附圖移到 Drive 垃圾桶並移除收件列。刪除紀錄阻擋同編號再次入件。 |
| 管理員 | `admin.works.list/save/publish/unpublish` | 儲存完整草稿，核准特定版本再排程發布。更新時帶預期版本。 |
| 發布流程 | `release.claim/check/result` | 專用簽章與短效任務授權。只可讀取已核准的特定作品版本、回寫該次結果。 |

**防重送與關單競態。** 先限制請求大小、頻率和暫存量，核對欄位、檔案格式與實際內容。以服務端計算的內容摘要和 `requestId` 核對重試。已成功且相同的要求沿用原回執，即使後來已關單。同編號不同內容回衝突。開放時先將附件寫入專屬暫存，再用與開關共用的 [ScriptLock](https://developers.google.com/apps-script/reference/lock/lock-service) 重查重複、開關及版本，完成收件寫入並確認後才回覆。併發重試只保留勝出的附件。鎖內不做大檔傳輸。拒收或部分失敗留下的孤立檔案交由清理工作核對。網路逾時先重試相同快照，不能顯示成功或自動另建單。[Apps Script 有用量限制](https://developers.google.com/apps-script/guides/services/quotas)，正式開放前需測量含編碼的最大附件、尖峰及錯誤恢復。

**作品發布。** Apps Script 登記核准版本，使用只授權目標倉庫的 GitHub App 觸發 [workflow_dispatch](https://docs.github.com/en/rest/actions/workflows#create-a-workflow-dispatch-event)，只傳工作編號。受信任的 main 工作核對簽章、基準版本和 ID，清除圖片中繼資料、轉成展示用 WebP，以欄位白名單產生 Markdown，執行既有檢查後僅提交核准檔案。下架同步移除展示檔。現有 [Pages workflow](../.github/workflows/pages.yml) 僅有讀取權，需另設受限寫入工作。一般 PR 不得接觸雲端憑證。使用 `GITHUB_TOKEN` 提交時，[不能依賴 push 自動開啟另一輪發布](https://docs.github.com/en/actions/how-tos/write-workflows/choose-when-workflows-run/trigger-a-workflow)，應在相同工作流程接續 Pages 部署。檢查站點實際版本後才回報上線，失敗保留已保存版本並可重試部署。

## 正式開發順序與驗收

| 階段 | 要完成的事 | 通過條件 |
| --- | --- | --- |
| 1. 登入和測試環境 | 確認勾勾站的網址與獨立 Apps Script 部署。共用 LanLan Pages 的 Telegram Bot，以獨立管理員名單驗證登入，另建私人 Sheets 和 Drive。 | 非名單帳號、偽造或過期票證、登出、撤權、直接呼叫均無法讀寫。公開產物中找不到密鑰、測試人名和原型按鈕。 |
| 2. 開關和投遞 | 預設關閉。完成首頁狀態、表單、附件、私人信箱，確認收件文字、保存期限和聯絡方式後再開放。 | 兩人同時修改、關單時送件、回應中斷、重試、上傳失敗、超額都不漏收或重複回報。私人檔案不可由未授權帳號讀取。 |
| 3. 作品更新 | 確認正式倉庫、發布權限和作者核可清單。先以一件測試作品走完流程。 | 草稿不外洩，更新不變網址，下架無殘圖，失敗可復原。根路徑及子路徑建置、封面、相鄰連結和 sitemap 都正確。 |

回復方式分開處理。委託故障時先從服務端暫停收件，再回復靜態關閉版。作品故障時保留上次成功部署，依核准紀錄重試。測試環境只使用虛構委託，不把正式帳號、私有連結或密鑰寫入本文件。
