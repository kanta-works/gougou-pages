# 作品發布與復原

勾勾按下發布後，由 Apps Script 派送單筆已核准的工作，GitHub Actions 重新產生網站。委託、私稿、原始大圖與 Telegram 權杖都不需要進入 Git。這份文件說明發布機制、首次設定與故障處理，不代表正式服務尚未啟用。目前部署與已驗證範圍見[服務現況](status.md)；私人環境及投件仍需獨立驗收。

## 第一次設定

1. 確認作者同意公開的作品，將網站原始碼和 [pages.yml](../.github/workflows/pages.yml) 放在專用倉庫的預設分支 `main`。先完成 Google Apps Script 和工作桌的設定，核對初始作品與 main 一致。首次上線前不要將這個資料夾的所有檔案直接提交。
2. 在該倉庫的 Settings → Pages，選擇 GitHub Actions。允許由 `main` 部署到 `github-pages`。確認 Actions 可以執行受信任的工作流程，且作品工作使用的 `GITHUB_TOKEN` 能按倉庫規則推送一般提交到 `main`。如果既有保護規則只接受 PR，先保留規則，改用維護者審核的發布方式或另行設計合規的權限。此流程不會強制推送或調降分支保護。
3. [建立專用 GitHub App](https://docs.github.com/en/apps/creating-github-apps/registering-a-github-app/registering-a-github-app)，關閉 Webhook，僅安裝到這個倉庫。倉庫權限選 Actions 讀寫及 Contents 唯讀。前者供 [workflow dispatch](https://docs.github.com/en/rest/actions/workflows#create-a-workflow-dispatch-event) 使用，後者用於[讀取當前分支版本](https://docs.github.com/en/rest/git/refs#get-a-reference)。下載 App 私鑰，安全保存於專案外。勿貼進對話、提交或放進網站的環境變數。
4. 依下表設定 Apps Script 指令碼屬性和該倉庫 Settings → Secrets and variables → Actions。測試環境與正式環境各自使用一組。所有能修改工作流程和 Apps Script 的人都應視為受信任的維護者。
5. 先在測試站手動執行一般部署，工作編號和版本都留白。確認站點登入正常後，改用工作桌核准一件測試圖，驗證完整發布流程。

| 設定 | 位置 | 填寫方式 |
| --- | --- | --- |
| `SITE_URL` | Apps Script 屬性及 Actions 變數 | 相同的 HTTPS 網站根網址，含實際子路徑及尾斜線。 |
| `WEB_APP_URL`、`PUBLIC_GAS_URL` | 前者在 Apps Script，後者在 Actions 變數 | 同一個已部署的 Apps Script Web App `/exec` 網址。 |
| `GITHUB_REPOSITORY` | Apps Script 屬性 | 完整的 `owner/repository`，大小寫與 Actions 的 `GITHUB_REPOSITORY` 相同。 |
| `GITHUB_APP_ID` | Apps Script 屬性 | GitHub App 設定頁上的數字 App ID。 |
| `GITHUB_INSTALLATION_ID` | Apps Script 屬性 | App 安裝至目標組織或帳號後的數字 installation ID。 |
| `GITHUB_PRIVATE_KEY` | Apps Script 屬性 | PEM 私鑰含首尾行，可將換行輸入成 `\n`。 |
| `RELEASE_SECRET` | Apps Script 屬性及 Actions **Secret** | 使用 `npm run setup:keys` 產生的同一份發布密鑰。與登入密鑰分開。輪替時先等待當前工作結束，再同步更新兩端。 |

## 委託開關和網站建置

管理員切換收件時，[Apps Script](../backend/apps-script/Requests.gs) 儲存狀態後，直接對 main 派送不含作品參數的一般部署，無需修改 Git 內容。一般部署和作品發布都會在建置前向 `commission.status` 取得最新的布林值與版本，透過 `GITHUB_ENV` 交給 Astro 和網站檢查。只將這兩欄寫入 Pages 的 `commission-state.json` 供工作桌核對。訪客直接讀取靜態 HTML。讀取失敗或格式錯誤會中止部署，維持上一版網站。關單時收件服務已立即拒收新件，與網站部署進度無關。

## 一次作品發布如何進行

1. [Release.gs](../backend/apps-script/Release.gs) 使用 [GitHub App JWT](https://docs.github.com/en/apps/creating-github-apps/authenticating-with-a-github-app/generating-a-json-web-token-jwt-for-a-github-app) 取得僅限本站的短效安裝權杖，讀取 main 後送出 `release_job` 和 `expected_sha`。派送時不傳送圖片、文字或 Drive ID。
2. 一般 PR 只執行唯讀驗證。僅在 main 的指定發布工作開啟寫入權。未填 `SITE_URL` 不部署。依 [GitHub concurrency](https://docs.github.com/en/actions/how-tos/write-workflows/choose-when-workflows-run/control-workflow-concurrency) 將同一分支的工作排隊。若等待期間 main 改變，此次發布停止，避免覆蓋較新版本。
3. [發布腳本](../scripts/release.mjs) 與 Apps Script 以 HMAC-SHA256 驗證 `release.claim`、`release.check` 和 `release.result`。簽章涵蓋操作、時間、一次性亂數和完整請求（含倉庫與工作編號）。時差超過三分鐘、重放或倉庫不符都拒絕。傳輸中斷時以新亂數重試同一工作。憑證和完整回應不輸出到執行紀錄。
4. `release.claim` 只讀取該次核准的內容。附件通過私人資料夾與 SHA-256 驗證後交付。[作品轉檔](../scripts/release-artwork.mjs) 只接受單張 JPEG、PNG 或 WebP，上限 5 MiB、3,200 萬像素，依拍攝方向轉正後將長邊限制在 1,440 px，保留比例、不放大小圖，[輸出 WebP 時移除中繼資料](https://sharp.pixelplumbing.com/api-output/)。圖片中的手寫落款照原圖保留。
5. 同名 Markdown 以固定欄位重新產生。更換標題維持原網址。下架會同時移除展示檔和 Markdown，先前公開的 Git 歷史仍然存在。禁止直接替換或下架 `wave`。保留手工維護的文章正文時，發布程序會停止以免意外覆蓋。
6. 建置與檢查通過後，重算兩個檔案的雜湊、檢視待提交清單，再透過 `release.check` 重驗工作與管理權限。只推送核准的同名檔案，回報 `saved`。由於 [GITHUB_TOKEN 的提交不會自動觸發一般 push 工作](https://docs.github.com/en/actions/how-tos/write-workflows/choose-when-workflows-run/trigger-a-workflow)，同一流程接續部署 `dist/`。最後檢查正式站 `release.json` 的版本和 GitHub main，成功才回報 `deployed`。

## 驗收與故障處理

- 本機執行 `node --test tests/release.test.mjs`。測試使用測試用金鑰、模擬 Drive 與暫存 Git 倉庫，不會對外推送。另執行 `npm test`、`npm run test:prototype`、`npm run check`、`npm run build` 和 `npm run test:site`。
- 測試站依序新增、只改文字、換圖、下架和重新上架。逐次核對首頁、單張網址、站點地圖、展示檔尺寸與工作桌狀態。下架後重新開啟草稿，確認預覽正確，不重新選圖就能再次發布。
- 工作桌保留核准作品的私人來源圖片。僅修改文字不會重新轉檔。舊作品若沒有私人圖片，會在下架前從本站公開倉庫備份同名 WebP，備份失敗則停止下架。若有已儲存的替換圖或文字，優先保留草稿版本。
- 下架失敗時作品可能仍在網站，重試下架會移除作品。請核對操作類型和線上版本再重試。
- 派送失敗先檢查 GitHub App 安裝權限、預設分支、變數和 Secret。建置失敗請查看 Actions 出錯的步驟，修正後從工作桌重試。不要把測試輸入或私稿放進工作流程的公開欄位。
- 已保存但未部署時，作品可能已出現在公開倉庫。從工作桌重試會核對既有提交是否仍在 main 歷史中，且這件作品的兩個檔案沒有被改動。符合才重新部署最新 main，不重複提交。若推送時斷線且未收到任何回報，先核對 main 與該次執行紀錄，避免誤建第二件作品。
- 後續一般 main 推送也會部署倉庫內的展示檔。需要緊急撤下公開內容時，同時檢查站點、倉庫和先前保存的副本。涉及敏感內容時先停止部署，交由維護者處理既有公開紀錄。
