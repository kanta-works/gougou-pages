# 勾勾的工作桌 · 啟用與維護

正式站使用同一個 `/exec` 提供 Telegram 登入、委託收件與作品管理。登入版僅供初次登記回呼，已啟用完整服務的站台請沿用完整版。

接手既有正式站時，先依[正式環境交接與復原手冊](operations-handover.md)核對環境、權限與版本，再進行日常操作。下方「第一次啟用」是建置說明，不是故障時的重設流程。本機缺少私有設定不代表正式服務尚未初始化。

## 目前能做的事

| 網址或指令 | 行為 |
| --- | --- |
| `/admin/` | 獨立的靜態管理頁，不列入 sitemap。未設定服務時停用登入。授權後可操作開關、收件、草稿與發布。 |
| `/commission/` | 依部署時的開關顯示表單或暫停說明，首頁保留信封摘要。停用 JavaScript 或服務異常都不能新送件。 |
| `npm run prototype` | 完全分開的本機試用站。兩個分頁同時開啟才能試填。僅供體驗，不連接任何帳號。 |
| `npm test` | 產生 Apps Script 並測試登入、權限、初始化、收件、作品管理及發布。使用模擬服務和暫存 Git 倉庫。 |
| `npm run build:backend` | 同時建置登入版 `build/telegram-login/` 和完整版 `build/apps-script/`。不會自動上傳。 |
| `npm run setup:keys` | 首次建置時在 `.local/gougou.keys.json` 建立獨立的登入與發布密鑰，重跑保留原值。既有正式站應先向持有人確認安全保管位置，勿因本機缺檔而重新產生。 |

正式網站只上傳 `dist/`。打包程式使用本機作品作為首次初始化的起點，不會在建置時連線讀取訂單。不要將 `.local/`、`build/`、`artifacts/`、Apps Script 設定、原畫或來信加入版本控制。不要將任何密鑰貼進聊天、議題或部署紀錄。

## 部署前要準備的資料

1. 勾勾和乾太各自的 Telegram **數字 ID**。兩人都有查看來信、開關委託、草稿與發布的權限。訪客無須登入。
2. 使用「GouGou Pages」的擁有者帳號。登入版只要求連線到外部服務。完整版另需 Drive、試算表和時間觸發器權限。Google 的 Drive 授權範圍涵蓋整個帳號，資料夾限制由程式執行。
3. 正式網站的完整 HTTPS 根網址和 GitHub 倉庫。建議使用獨立網域，因為相同網域的其他 Pages 專案共用瀏覽器來源。路徑仍可使用 `/gougou-pages/`。
4. LanLan Pages 現有 Telegram Bot 的 Login Widget 設定權限。登入沿用同一隻 Bot。只有發布作品時才需要勾勾專用的 GitHub App。
5. 與勾勾確認展示作品名單、資料用途說明、收件後的保存與刪除方式，以及供委託人提出刪除申請的聯絡管道。目前使用勾勾的 X。

## 第一次啟用

本節的本機檔案敘述保留初次設定紀錄，只適用當時的工作副本，不代表每台電腦的現況。

### 1. 更新勾勾的 Google Apps Script

專案的 Google Drive 檔案集中放在「GouGou Pages」。上傳、下載時都以這個資料夾或其子資料夾為準。保留現有的獨立 `gougou-pages` Apps Script。讓 BotFather 持續使用原回呼網址時，請在「部署 → 管理部署作業」選擇原部署，點編輯並[建立新版本](https://developers.google.com/apps-script/concepts/deployments)。另開部署會得到另一個網址。

- 持有人提供的本機私有設定中，`.local/deployment.json` 可記錄專案資料夾與原部署。`.clasp.json` 應指向同一個指令碼的**完整版**建置目錄。每份工作副本未必具有這些檔案，先與平台資料核對，不能只憑檔名認定環境。兩個檔案均不進版控，登入憑證另存於指令碼屬性。缺檔時依[交接清單](operations-handover.md#交接清單與安全查核)聯繫持有人。
- 只部署登入時，用 `build/telegram-login/Code.gs` 和同目錄的 `appsscript.json`。未配置網站前，回呼頁顯示登入尚未開放。此版本沒有試算表、作品、收件與發布服務。請勿將登入版單檔與完整版多檔放在同一專案版本。
- 升級完整版時，確認建置來源只含可公開的作品，執行 `npm test`。使用 [clasp](https://github.com/google/clasp) 時以指定帳號登入並開啟 Apps Script API。若在新電腦操作，將現有專案的指令碼 ID 寫進本機專用檔案 `.clasp.json`。

```json
{
  "scriptId": "填入專用的指令碼 ID",
  "rootDir": "build/apps-script"
}
```

[clasp push 會替換目標專案的整份程式](https://github.com/google/clasp#push)。先檢查 `clasp show-file-status` 只含 `build/apps-script` 下的 `.gs` 和 `appsscript.json`，確認目標是勾勾專用專案再執行 `clasp push`。不要指向 lanlan 的部署。後續修改程式需重新建置、上傳、建立版本並更新既有部署。

若這次先驗證 Telegram 設定，可直接進入第 3 步執行 `checkTelegramLogin_`。這項檢查不讀寫 Drive 或 Sheets。實際登入工作桌後會載入作品和信箱，測試完整流程前請完成第 2 步。

### 2. 初始化私人儲存區

先確認完整版的指令碼已上傳，指令碼屬性 `PROJECT_FOLDER_ID` 指向「GouGou Pages」本身。該資料夾與指令碼都維持擁有者專用。資料夾設定缺失、指令碼移出或共用權限異常時，程式會拒絕初始化，不會改到個人雲端硬碟根目錄建檔。

在 Apps Script 編輯器執行 [setupGougou_](../backend/apps-script/Storage.gs) 並授權。它會在「GouGou Pages」內建立「gougou-pages 私人資料」，使用 [Drive 進階服務](https://developers.google.com/apps-script/guides/services/advanced) 直接在此建立試算表，並建立兩個子資料夾和每日暫存清理工作。如果改綁標準 Google Cloud 專案，需另外啟用 Google Drive API。

| 自動產生的屬性 | 用途 |
| --- | --- |
| `ROOT_FOLDER_ID` | GouGou Pages 下的 gougou-pages 私人資料 |
| `WORKS_FOLDER_ID` | 作品草稿與仍在使用的私人圖片 |
| `REQUESTS_FOLDER_ID` | 委託附件 |
| `DATABASE_ID` | 管理試算表 |

工作表為 `Settings`、`Works`、`PublishJobs`、`Requests`、`History`。首列固定為 `key` 與 `recordJson`。新專案預設暫停接單。第一次執行匯入核准作品，後續執行保留既有作品、開關、信箱及觸發器。若發現權限不符或檔案被移動，先修復原資源，勿任意清除 ID。不要把資料夾放進作者分享的作品集或開啟連結分享。使用未授權帳號檢驗無法讀取。

### 3. 與 LanLan Pages 共用 Telegram Bot

在 [部署 Web App](https://developers.google.com/apps-script/guides/web) 選擇以部署者執行、允許任何人存取。原因是訪客投件無須 Google 登入。匿名入口只允許查收件狀態、交件和啟動身分驗證，其他操作在服務端驗權。若 Google Workspace 管理政策禁止匿名 Web App，保留關單並先解決部署限制。

開啟 [BotFather](https://t.me/BotFather) 小程式，選取 **LanLan Pages 已使用的 Bot → Login Widget**。沿用現有 Client ID、Client Secret 和 RS256。登入本身無須 Bot Token，收件通知才使用。保留既有 Bot、密鑰與 webhook。

在**勾勾獨立的 Apps Script 專案**開啟「專案設定 → 指令碼屬性」。登入共用下表的兩個 `TELEGRAM_CLIENT_*` 值。另行授權通知後，可共用同一隻 Bot 的 Token。兩站各自保管一份，勿整批複製 LanLan 設定，也不要將憑證放進網站 `.env` 或 GitHub Pages。

| 屬性 | 設定 |
| --- | --- |
| `SITE_URL` | `https://gougou.kanta.works/`，須含尾斜線 |
| `WEB_APP_URL` | `https://script.google.com/macros/s/勾勾部署識別碼/exec`，使用勾勾 Web App 的部署網址 |
| `TELEGRAM_CLIENT_ID`、`TELEGRAM_CLIENT_SECRET` | 分別填入同一隻 Bot 的數字 Client ID 與 Login Widget 的 Client Secret |
| `ADMIN_TELEGRAM_IDS` | 只填勾勾和乾太的 Telegram 數字 ID，以半形逗號分隔。名單空白或格式錯誤時拒絕登入。 |
| `TELEGRAM_BOT_TOKEN` | 通知用 Bot Token，Bot 必須與登入 Client ID 相符。只放在私人指令碼屬性。 |
| `TELEGRAM_NOTIFY_USER_IDS` | 本站另行核准的通知收件人數字 ID，以半形逗號分隔。只傳給同時列在本站管理員名單的私人帳號，留空停用通知。 |
| `SESSION_SECRET` | 本機 `.local/gougou.keys.json` 的同名值，僅供勾勾站使用 |

1. 在勾勾的 Apps Script 編輯器執行 [`checkTelegramLogin_`](../backend/apps-script/Auth.gs)。它會檢查設定格式，並將 `WEB_APP_URL` 和[專案部署網址](https://developers.google.com/apps-script/reference/script/service#getUrl())比對。若有多個部署而網址不符，請先核對「管理部署」中的專案與部署識別碼。記錄只會列出 Client ID、工作桌網址和回呼網址。這一步不會連線至 Telegram，也無法驗證密鑰是否正確。
2. 確認 Client ID 與 LanLan 使用的 Bot 一致。在該 Bot 的 **Login Widget → Allowed URLs** 保留所有舊網址，**追加**勾勾完整的 `WEB_APP_URL`。[Telegram 允許登記多個回呼網址](https://core.telegram.org/bots/telegram-login#registering-your-allowed-urls)。本站走 OIDC，回呼使用精確的 `/exec`，請勿填入 `/dev`、工作桌 `/admin/` 或只有網域的網址。
3. 依第 4 步讓勾勾站的登入服務指向同一個 `/exec`，再分別測試兩站登入。只在 LanLan 名單中的帳號應無法登入勾勾站。若要取消串接，在 Allowed URLs 僅移除勾勾的回呼網址，清除勾勾站的管理員名單並停用本站登入入口。

兩站各自保有管理權限、登入票證與工作階段。請限制兩個 Apps Script 專案的編輯權限，因為任一專案的 Client Secret 外洩都會影響兩站。若需輪替，請一併更新兩邊的指令碼屬性，再分別驗證登入。

登入使用 OIDC 授權碼、PKCE S256、一次性 state 與 nonce，僅請求 openid 和 profile。[Auth.gs](../backend/apps-script/Auth.gs) 取回 Telegram 公鑰並驗證簽章、發行者、受眾、期限與 nonce，再比對驗證過的 profile.id。登入視窗若未自動關閉，可在成功頁按「返回工作桌」，由發起登入的原分頁交換一次性票證。工作階段只存在分頁記憶體，最長一小時，Apps Script 快取清空可能提早失效。登出或重新整理後需再登入。撤權時移除允許名單中的 ID，下一次管理請求將被拒絕。

#### 新委託的 Telegram 通知

先讓收件人與這隻 Bot 開始私人對話，再設定本站通知名單。不要複製其他站的名單。共用 Token 讓兩個專案都能以這隻 Bot 傳訊，若輪替需同步更新兩站。網站管理員權限不會自動訂閱通知。要撤銷通知就從本站通知名單移除該 ID。

[checkRequestNotifications_](../backend/apps-script/Notifications.gs) 可確認 Bot 身分、有效收件人數和最近一筆同意通知的新件結果，不會發訊息。若編輯器選單略過底線結尾的私人函式，在未部署的編輯草稿暫時加上 `function verifyGouGouTelegramInEditor() { checkRequestNotifications_(); }`，執行並查看紀錄。完成後移除暫用函式再儲存，切勿將暫用入口部署為 Web App。實測時先核對名單，再用標明測試用途的委託和收件編號末六碼比對結果。

新表單勾選資料用途後會同時送出 `consent` 和 `telegramConsent`。舊表單的來信照常收件，不傳 Telegram。新件寫入試算表後才送出純文字、編號、暱稱、聯絡方式、需求和工作桌連結。附圖使用 [sendDocument](https://core.telegram.org/bots/api#senddocument) 上傳已驗證的原始檔案，無須分享 Drive 連結。說明超過 1024 字元時先用 [sendMessage](https://core.telegram.org/bots/api#sendmessage) 傳完整文字，再靜音附圖。

私人 `Requests` 的 `notification.status` 記錄 Telegram 回覆。全部確認為 `sent`，部分確認為 `partial`，明確拒絕為 `failed`，連線或回覆不明為 `unknown`，未完成回寫為 `pending`，設定不完整為 `unconfigured`，舊版未同意為 `skipped`。失敗不會撤銷收件。相同編號重送、修改案件狀態或變更名單都不會補發。遇到不明結果時先核對私人信箱和對話，避免重複傳送。

### 4. 網站與作品發布

GitHub Pages 使用自訂網域 `gougou.kanta.works` 和 HTTPS。Actions 的 `SITE_URL` 與 Apps Script 的 `SITE_URL` 一致。登入階段只設 `PUBLIC_LOGIN_GAS_URL` 為原本的 `WEB_APP_URL`，首頁和委託頁不會查詢尚未開放的服務。完整版部署到同一個 `/exec` 並完成私人資料初始化後，將該網址設為 `PUBLIC_GAS_URL`，清除 `PUBLIC_LOGIN_GAS_URL` 並重新建置網站。

依[作品發布與復原](release.md)設定 GitHub App、安裝權限及 `RELEASE_SECRET`。作品發布和委託開關共用同一個 GitHub App。未設定發布權限時，可測試登入、存草稿，開關無法自動更新網站。不要把 `PUBLIC_GAS_URL` 指向他人的服務。

本機 `npm test` 以臨時金鑰和兩個獨立執行環境驗證共用 Bot 的權限隔離。測試不需要真實憑證。正式開單前，請用測試資料完成以下驗收。

- 勾勾、乾太都可登入。第三個帳號、撤權的帳號和失效票證都無法取得私人內容。
- 確認首頁、直接進委託頁及子路徑都能更新開關。開單後用虛構資料試填，再驗證關單後無法新增。刻意重送同一份資料只收到一筆。
- 驗證含圖投件、私人附件、聯絡資訊與處理狀態。附件直連不可公開。實測 5 MiB 上限與 [Apps Script 配額](https://developers.google.com/apps-script/guides/services/quotas)。
- 用一件測試圖驗證新增、改名、換圖、下架和發布重試。確認草稿與私人資料未進入 Git 或 Pages。

## 日常操作

勾勾主責日常收件與刪除申請，乾太負責技術復原。兩人互為工作桌管理備援，Google、GitHub 與 DNS 的平台權限仍須分別確認。暫停／恢復收件、部署失敗的處理順序與無法登入時的停止條件，見[正式環境交接與復原手冊](operations-handover.md)。

**開關委託**　按「開放委託」或「暫停接單」後，Apps Script 核對版本、寫入試算表，隨即套用收件規則，再要求 GitHub Pages 重新部署。首頁、彈窗及委託頁均使用部署時寫入的 HTML，訪客瀏覽時不查開關。舊分頁送件時，服務端仍會檢查最新設定，已關單就拒收並在原分頁保留內容供複製。

在工作桌按「重新整理」會比對試算表和網站的 `commission-state.json`。顯示「公開網站已同步」才表示兩者一致。若長時間未同步，請查看 GitHub Actions。派送或建置失敗後可按「重新部署委託資訊」，沿用同一設定與版本。也可在 Actions 手動執行一般部署，工作編號和版本留空。

**收件**　收件欄位為暱稱、聯絡方式、需求、同意欄，以及選填的一張 JPG、PNG 或 WebP，最大 5 MiB。防濫用預設每十分鐘同一聯絡方式 3 次、全站 20 次，每 24 小時 80 次新投遞嘗試。這是防濫用限制，非接案名額。重試已成功的相同內容會取回原編號。

**信箱。** 列表顯示摘要。打開單件才讀取聯絡方式與私人圖片。更新「待查看、洽談中、已接案、已婉拒」只影響內部紀錄。請用委託人留下的方式回覆。收件通知只給指定管理員，不會自動回覆委託人。

**刪除委託。** 打開「委託信箱」中的來信，按「刪除委託」。核對暱稱與收件編號後按「確認刪除」，或按「取消」回到詳情。工作桌會從試算表移除這一列，並把該筆私人參考圖移到 Google Drive 垃圾桶。沒有附圖就只移除委託。工作桌沒有復原按鈕，刪除不會撤回先前傳到 Telegram 的訊息和附件。

清理判定、申請處理及各份資料的核對方式，依[委託資料保存與刪除規範](commission-retention.md)執行。

伺服器會檢查管理權限、目前版本、檔案所屬資料夾和內容。若顯示版本已更新，請重新整理後再核對。若附件異常或刪除中斷，先核對試算表、委託附件資料夾和垃圾桶，不要只按檔名刪檔。若試算表仍留有原件，程式會嘗試還原剛移到垃圾桶的圖。為防止舊表單延遲送達後重建委託，`History` 保留收件編號摘要、操作者、時間及刪除狀態，不會複製聯絡方式、委託內文、參考圖或 Drive 檔案 ID。

**作品。** 新增或修改時先存草稿，點「儲存並發布」並確認後才進入 GitHub 流程。每次只發布一件。上線後保留穩定網址，發生衝突時先更新清單。一般作品下架會從下一版展示清單及網站移除，舊 Git 歷史仍會保留。下架後開啟私人草稿，等預覽載入即可按「儲存並發布」，不需重新選圖。若另有未發布的編輯，下架會保留已存的草稿版本。封面 `wave` 的輪廓與版位綁定原圖，只能在工作桌改文字和排序。

**清理。** 每日清理只將超過 24 小時、公開版與草稿均未引用且符合本站命名規則的暫存圖移至垃圾桶。已收件的附件與聯絡資料不會自動刪除。收到刪除要求時，由資料持有人核對對方身分與編號，再依保存政策處理該筆紀錄、關聯檔案、管理員收到的 Telegram 訊息與附件、備份與垃圾桶。暫停收件不會自動刪除來信。
