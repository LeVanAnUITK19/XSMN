# Báo cáo kiểm thử hiệu năng production XSMN

Ngày chạy: 04-12-2026, múi giờ Asia/Saigon. Bộ kết quả so sánh chính được chọn là benchmark 10 RPS đã hoàn tất 3 lần cho mỗi kiến trúc. Lượt 20 RPS sau TTL được lưu như thử nghiệm phụ chưa hoàn tất và không dùng cho kết luận/CV. Toàn bộ workload chỉ dùng GET, dữ liệu xổ số lịch sử và cache warm; không ghi database, purge cache, tạo tài nguyên trả phí hay thay đổi cấu hình production.

## Cập nhật sau khi tăng Cloudflare TTL — 04-12-2026

Đây là preflight chỉ đọc sau khi TTL được đổi, không phải lượt k6. GET trực tiếp Render trả HTTP 200, 3.933 byte; DNS 54,6 ms, TCP 112,7 ms, TLS 449,6 ms, TTFB 560,7 ms và tổng 560,9 ms. GET qua Worker cũng trả HTTP 200, cùng kích thước body.

Ba GET cùng URL qua Worker trên PoP `SIN` đều trả `Cache-Control: public, max-age=300`, `CF-Cache-Status: HIT`, `Age` lần lượt 94, 99 và 109 giây, cùng SHA-256 body `bf384394c9fb3cf6ab8e04c22010c8a875cef10c853f9ecc7badfc4377ccf201`. Header `X-Cache` vẫn là `MISS`; nó không phủ định `CF-Cache-Status: HIT` ở edge, nhưng ý nghĩa chính xác của header nguồn chưa được xác minh từ Worker source. Thời gian ba probe Worker dao động 711–3.494 ms, mẫu quá nhỏ để kết luận hiệu năng hoặc nguyên nhân độ trễ.

Sau preflight, người dùng cung cấp ảnh quota mới và yêu cầu chạy lại ba kiến trúc ở 20 RPS. Kết quả chưa hoàn chỉnh được ghi riêng bên dưới; không dùng nó thay cho benchmark 10 RPS trước đó và không tạo CV claim mới. Quota được đối chiếu trước lượt chạy; giá trị sử dụng tài khoản không đưa vào bản công khai. Local staging chưa khởi chạy; Docker/WSL không khả dụng, nhưng lượt này không cần staging.

Raw preflight: `results/20261204T132442Z/production-preflight.json` và `results/20261204T132442Z/cloudflare-ttl-post-change.json`. Lượt 10 RPS ở phần sau là benchmark lịch sử chạy với TTL edge 10 giây.

## Thử nghiệm phụ production 20 RPS sau TTL 300 giây — dừng an toàn, chưa hoàn tất

Ngày 04-12-2026, workload dùng GET, dataset lịch sử SHA-256 `b6a1ce254f29c831d7908681f6245d9308bd0dd5d462c0ec20ae0cf99a9195f9`, 20 RPS trong 60 giây, warm cache, 50 VU preallocated/100 tối đa và 30 giây hồi phục. Các hàng A/B dưới đây là repetition 1/3 hoàn tất. Hàng C bị dừng giữa repetition 1 sau nhiều lỗi TCP tới Cloudflare; không phải một so sánh hoàn chỉnh.

| Kịch bản | Trạng thái | API requests ghi nhận | Thành công | Lỗi | Error rate | Throughput quan sát* | Avg thành công | P50 | P95 | P99 | Dropped | Origin HTTP | Mongo queries | Redis hits | Edge hits/misses |
|---|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| A. Baseline | 1/3 hoàn tất | 1.201 | 1.201 | 0 | 0,00% | 20,02 RPS | 146,40 ms | 134,17 ms | 230,26 ms | 329,83 ms | 0 | 1.202 | 2.402 | 0 (bypass) | — |
| B. Redis Only | 1/3 hoàn tất | 1.200 | 1.200 | 0 | 0,00% | 20,00 RPS | 104,49 ms | 96,70 ms | 162,65 ms | 257,87 ms | 0 | 1.200 | 0 | 1.200 | — |
| C. Cloudflare + Redis | Bị dừng | 1.160* | 1.151 | 9 | 0,78% | 19,33 RPS* | 213,12 ms | 89,64 ms | 740,96 ms | 1.651,38 ms | 0* | 5* | 0* | 5* | 1.146 / 5* |

`*` C là số liệu partial, không dùng để tuyên bố throughput hay hiệu năng ổn định. Trong 1.151 response thành công của C, 1.146 được phân loại edge HIT và 5 edge MISS (99,57% hit trong mẫu thành công partial). P95/P99 vượt mục tiêu 500/1.500 ms; throughput quan sát 1.160 request chia cho cửa sổ nominal 60 giây thấp hơn 99% mục tiêu. Error rate 9/1.160 vẫn dưới 1%, nhưng lỗi TCP liên tiếp kích hoạt stop guard trước khi lượt có thể được chấp nhận.

Kiểm tra tính đúng dữ liệu: A đạt 2.402/2.402 checks và B đạt 2.400/2.400. C đạt 2.302 checks; 18 checks lỗi tương ứng hai checks của mỗi request thất bại, không phải payload sai từ response thành công.

![Latency P50/P95/P99 quan sát được ở repetition 1; Cloudflare + Redis là lượt partial](results/20261204T135925Z/partial-latency-20rps.svg)

### Lý do dừng và phục hồi

- Raw log C ghi một TCP reset (`error_code=1220`), sáu lỗi kết nối (`1213`, Windows `10060`), một response timeout (`1050`, 30 giây trong lúc nhận body) và một `context canceled` (`1000`) sau khi dừng. Không retry. Không có HTTP 429, lỗi xác thực, hay response sai trong 1.151 response thành công; 9 lỗi đều không có status HTTP hợp lệ hoặc bị hủy.
- Log k6 xác nhận các lần lỗi kết nối tới `104.21.22.122:443`; đây là IP Cloudflare edge, không phải Render origin. Kết quả direct Render/Redis tại cùng 20 RPS hoàn tất không lỗi, và dashboard Cloudflare trước lượt ghi 0 runtime errors. Bằng chứng nghiêng về đường tải/mạng giữa runner và edge hoặc response bị kẹt khi nhận; chưa đủ để quy kết chính xác cho máy local hay Cloudflare. Không có bằng chứng ở đây để kết luận Render/MongoDB quá tải.
- Cache TTL 300 giây đang hoạt động trong mẫu C: 1.146 edge HIT, 5 MISS, 5 origin requests, 0 Mongo queries. Tỷ lệ này thuộc lượt partial.
- Sau khi dừng, GET health trả 200 từ Render trong 339,81 ms và từ Worker trong 4.502,54 ms. A/B teardown không báo process restart; C bị hủy nên không xem là lượt hoàn tất để xác nhận toàn bộ lifecycle.
- Load-generator monitor chỉ thu được repetition Baseline đầu tiên: k6 CPU tăng 0,672 giây trong 56 giây, working set cực đại 76,9 MiB; host adapter delta 0,80 MB gửi/5,64 MB nhận. Các số đó không bao phủ repetition Cloudflare. `dropped_iterations=0` trong cả ba summary; CPU/memory evidence không cho thấy load generator bão hòa ở lượt được quan sát.

Quota của Render, Upstash, Atlas và Cloudflare đã được kiểm tra từ dashboard người dùng trước lượt chạy. Ảnh là snapshot tại thời điểm kiểm tra; số dư sau bài test không được đọc trực tiếp. Bản công khai không chứa quota snapshots hoặc số liệu sử dụng tài khoản.

Raw k6, log lỗi, readiness, recovery probes, partial CSV, biểu đồ latency và load-generator monitor nằm tại `results/20261204T135925Z/`. Biểu đồ chỉ trực quan hóa repetition 1: A/B hoàn tất, C partial; đây không phải benchmark so sánh hoàn chỉnh. Quota snapshots và tệp tạm không nằm trong bản công khai. Một lượt Baseline trước đó bị ngắt bởi guard throughput sai (counter rate tính cả setup/teardown) được giữ riêng tại `results/20261204T135521Z/`, không gộp vào kết quả trên. Không tạo CV claim 20 RPS từ lượt partial này.

## Kết quả chính được chọn — benchmark 10 RPS trước khi đổi TTL

Đã chạy đủ ba kịch bản ở 10 RPS, mỗi kịch bản 3 lần × 60 giây. Có 5.405 request API đo được: 5.404 thành công, 1 timeout (0,02% lỗi tổng), 0 dropped iterations. Tất cả 5.404 response thành công vượt qua cả kiểm tra status và schema/dữ liệu. Hai check thất bại còn lại thuộc cùng request timeout, không phải response sai dữ liệu. Mỗi lần chạy xác nhận process Render không khởi động lại.

Một request timeout đơn lẻ được giữ trong error rate; k6 không retry. Mục tiêu cuối lượt dưới 1% đạt. Không thấy HTTP 429, lỗi xác thực hoặc dữ liệu không đúng. Không có ba request lỗi liên tiếp trong cùng VU.

Safety guards: ngưỡng lỗi HTTP/API mỗi lượt là dưới 2% với `delayAbortEval=60s`; tối đa 2 lỗi liên tiếp trong cùng VU; dừng ngay khi có 429, 401/403 hoặc response sai dữ liệu; dừng nếu có dropped iteration. Báo cáo bộ ba kịch bản kiểm tra thêm mục tiêu lỗi tổng dưới 1%.

## Kiểm tra tải tăng dần

Các lượt này chạy trên Baseline direct Render, với instance đã warm:

| Tải | Thời lượng | Tổng request | Thành công | Lỗi | Throughput | Avg latency* | P50* | P95* | P99* | Dropped |
|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| 1 RPS | 60 giây | 60 | 60 | 0 | 1,00 RPS | 152,43 ms | 134,16 ms | 253,35 ms | 336,85 ms | 0 |
| 5 RPS | 60 giây | 300 | 300 | 0 | 5,00 RPS | 143,86 ms | 132,58 ms | 205,56 ms | 222,71 ms | 0 |
| 10 RPS | 60 giây | 601 | 601 | 0 | 10,02 RPS | 134,59 ms | 128,72 ms | 179,03 ms | 255,59 ms | 0 |

*Chỉ tính request thành công. Chọn 10 RPS làm tải so sánh chính của bộ progressive vì lượt gate đạt đủ 60 giây, không lỗi và không dropped iteration. Thử nghiệm 20 RPS riêng sau TTL được báo cáo ở đầu tài liệu và đã dừng an toàn tại kịch bản C.

## Cấu hình so sánh

- A — Baseline: k6 → Render API, Redis bypass theo request benchmark.
- B — Redis Only: k6 → Render API → Redis → MongoDB khi cache miss.
- C — Full Optimization: k6 → Cloudflare Worker → Render API → Redis → MongoDB khi cache miss.
- Cùng dataset `production-read-only.sample.json`, SHA-256 `b6a1ce254f29c831d7908681f6245d9308bd0dd5d462c0ec20ae0cf99a9195f9`, 10 RPS, 60 giây, 3 lần/kịch bản, runner cùng máy tại Việt Nam. Ba kịch bản dùng cùng Render origin. Một process chạy xuyên suốt từng lượt; kiểm tra teardown không thấy process restart.
- Backend commit được ghi nhận là `1748a92bfea8c3cdd444ca175ca99e163bf33bf3` (HEAD trong checkout). Endpoint production không xuất commit SHA, nên SHA triển khai không thể được đối chiếu trực tiếp. Cả ba kịch bản dùng cùng origin; từng lượt kiểm tra teardown xác nhận process không restart bên trong lượt.
- Tất cả lượt dùng cache warm, không xóa cache. TTL cấu hình Redis: kết quả 1.800 giây, filter 300 giây, filter theo ngày 3.600 giây. TTL edge Cloudflare được đo riêng là 10 giây.
- Render plan là Free theo ảnh dashboard đã cung cấp. DNS CNAME trỏ `gcp-us-west1-1`; vùng dịch vụ trong trang Render không được xác minh độc lập. Runner: máy Windows tại Việt Nam, k6 v2.2.0.

## Kết quả ba kịch bản

Độ trễ Avg/P50/P95/P99 dưới đây là trung vị của thống kê từng lần chạy, chỉ tính response thành công. Error rate tính trên mọi request API, kể cả request thất bại. Throughput = tổng request API ÷ 180 giây đo.

| Kịch bản | Tổng request API | Thành công | Lỗi | Error rate | Throughput | Dropped | Avg | P50 | P95 | P99 | Origin HTTP req | Mongo queries | Redis hit ratio | Cloudflare hit ratio | Process CPU delta | RSS đầu → cuối | Payload client B/s | Origin bytes B/s |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| A. Baseline | 1.801 | 1.801 | 0 | 0,00% | 10,01 RPS | 0 | 132,6 ms | 126,3 ms | 170,9 ms | 252,0 ms | 1.802 | 3.602 | — (bypass) | — | 7,67 s | 75,1 → 75,2 MiB | 17.635 | 8.255 |
| B. Redis Only | 1.801 | 1.801 | 0 | 0,00% | 10,01 RPS | 0 | 94,4 ms | 90,7 ms | 121,1 ms | 190,0 ms | 1.801 | 0 | 100,00% (1.801/1.801) | — | 4,59 s | 75,2 → 75,6 MiB | 17.650 | 8.259 |
| C. Cloudflare + Redis | 1.803 | 1.802 | 1 | 0,06% | 10,02 RPS | 0 | 157,6 ms | 88,0 ms | 447,8 ms | 1.139,6 ms | 168 | 0 | 100,00% (168/168) | 90,68% (1.634/1.802) | 1,29 s | 75,6 → 75,6 MiB | 17.656 | 769 |

Trong 5.405 request API, k6 ghi nhận 5.477 HTTP request tổng cộng; phần chênh gồm warm-up và scrape `/metrics`. Bảng dùng request API làm mẫu số cho throughput/error rate. Origin HTTP requests và Mongo queries lấy từ Prometheus counter delta theo process; request ngoài bài đo trong cùng lúc có thể làm thay đổi delta.

### Chênh lệch so với Baseline

- Redis Only giảm P95 29,17% (170,9 → 121,1 ms), giảm MongoDB query counter 100% (3.602 → 0) và đạt 100% Redis hit trên cache warm.
- Cloudflare + Redis giảm Origin HTTP counter requests 90,68% (1.802 → 168), giảm MongoDB query counter 100% và ghi nhận 90,68% edge HIT. Tuy vậy P95 tăng 162,01% (170,9 → 447,8 ms); đây không phải cải thiện latency. Avg thành công của Full Optimization cũng cao hơn Baseline.
- Origin bandwidth counter giảm từ 8.255 xuống 769 B/s ở Full Optimization. Payload JSON ở client tương tự giữa ba kịch bản; byte/s này không gồm header/TLS.
- CPU và RAM là process metrics ứng dụng, không phải peak CPU/RAM host metrics của Render.

![P95 latency trung vị theo kịch bản tại 10 request/s](results/20261204T123842Z/performance-comparison-10rps.svg)

## Điều tra timeout và ổn định mạng

### Lượt dừng trước

Raw summary giữ tại `results/20261204T100522Z/baseline-warm-r1-1.json`. Lượt đó có 23 request API, 22 thành công, 1 lỗi TCP (`ConnectEx` tới `216.24.57.16:443`), tỷ lệ lỗi 4,35%, dừng sau 24,2 giây và 0 dropped. Summary k6 không lưu `error_code` theo request; thông báo ConnectEx được ghi lại riêng trong `network-diagnostics.json`. Không dùng lượt này làm số liệu hiệu năng hoặc CV.

### Các phép kiểm tra mạng

- Biến proxy của phiên local trỏ tới `http://127.0.0.1:9`; curl đi qua proxy thất bại với mã 7 vì không có listener. Đây là lỗi cấu hình proxy cục bộ đã xác minh.
- `curl --noproxy '*'` kết nối TCP tới Render trong 44 ms nhưng Schannel dừng ở TLS với `SEC_E_NO_CREDENTIALS`. Vì k6 cũ báo IP Render trực tiếp, proxy sai không chứng minh được nguyên nhân của timeout đó.
- Node HTTPS bỏ qua biến proxy đã gọi health, results và `/metrics` thành công 9/9 vòng; status 200, body results cùng SHA-256. DNS phân giải Render qua CNAME tới `gcp-us-west1-1`. Docker không có; WSL bị từ chối quyền truy cập.
- Do không truy cập được log Render ở đúng timestamp cũ, không thể đối chiếu sự kiện đó với log/monitoring của nền tảng. Bằng chứng hiện có phù hợp với một gián đoạn TCP thoáng qua; chưa có bằng chứng để kết luận backend quá tải.
- Trong bộ so sánh mới có đúng 1 timeout ở Full Optimization lần 3, request `filter-province` qua Worker. `error_code=1050`; thời gian chờ response 30.001,8 ms, còn TCP connect/TLS trong request đó là 0 ms. Kết quả này là timeout lúc chờ response, không phải TCP connect timeout. Không retry. Lỗi được giữ trong tổng request và latency all-request raw.
- Không xuất hiện lỗi 429, lỗi auth, sai response, ba lỗi liên tiếp trong một VU hay restart process. Các run k6 kết thúc thành công; lỗi đơn lẻ vẫn được phản ánh trong error rate.
- Hai trục trặc khởi chạy local trước đó cũng được giữ trong `results/20261204T123713Z/`: Git Bash bị Win32 error 5, sau đó MSYS đổi `/metrics` thành đường dẫn Windows. `run-benchmark.sh` chỉ được thêm `MSYS_NO_PATHCONV=1` để sửa truyền biến môi trường cho k6 Windows; không có thay đổi production.

## Xác minh cache Cloudflare

GET cùng URL trên cùng kết nối/PoP `SIN` trả `Cache-Control: public, max-age=10`. Lần đầu: `CF-Cache-Status: DYNAMIC`, `X-Cache: MISS`; sau 1 giây: `HIT`, `Age: 1`; sau 12,5 giây: trở lại `DYNAMIC/MISS`. Body SHA-256 không đổi. Đây là bằng chứng runtime rằng Worker thực sự phục vụ edge cache cho URL đó với TTL quan sát được 10 giây.

Trong tải chính thức, 1.634/1.802 response có trạng thái edge quan sát được là HIT (90,68%). Worker source/dashboard không truy cập được do yêu cầu đăng nhập, nên chưa kiểm tra trực tiếp mã nguồn, cache key hay invalidation implementation. Không deploy hoặc thay đổi Worker.

## Quota và giới hạn tài khoản

Quota của Render, Upstash, MongoDB Atlas và Cloudflare được người dùng đối chiếu qua dashboard trước khi chạy. Các ảnh dashboard không phải telemetry live sau test; chi tiết quota/usage cấp tài khoản đã được lược khỏi bản công khai. Không tạo dịch vụ trả phí hoặc thay đổi cấu hình cache trong các bài kiểm thử. Không có API billing tự động, nên báo cáo không khẳng định số dư quota sau lượt chạy.

## Đối chiếu README.vi.md

`README.vi.md` nêu bài cũ 1.000 concurrent users qua Cloudflare, 849 req/s, Avg 301 ms, P95 900 ms, error 0,01% và 194.678 request. Không có raw export kèm commit, dataset, thời lượng, endpoint mix, TTL/cache-state và vị trí runner để xác nhận điều kiện ấy. Bài này là 10 RPS direct-origin/Worker, workload lịch sử, cache warm và 3 × 60 giây. Điều kiện không tương đương, nên không tính % cải thiện trực tiếp hoặc thay thế số README bằng một tuyên bố so sánh.

## Bảo toàn bằng chứng và đầu ra

- 9 raw k6 summaries, per-run logs/readiness, `config.json`, `comparison.csv` và SVG: `results/20261204T123842Z/`.
- Network diagnostics and progressive-load evidence: `results/20261204T121926Z/`; raw quota snapshots are intentionally excluded from the public repository.
- Lượt kết nối dừng sớm còn nguyên ở `results/20261204T100522Z/`; lượt wrapper không tạo tải ở `results/20261204T123713Z/`.
- Ghi chú minh bạch: lượt gate 1 RPS đầu tiên gọi k6 thủ công thiếu `SUMMARY_PATH`, nên k6 ghi vào `results/summary.json`. Tệp này trùng byte với `results/20261204T121926Z/baseline-warm-r1-1.json` và được loại khỏi bản công khai như bản sao dư thừa. Raw của lượt TCP thất bại vẫn còn nguyên ở thư mục timestamp riêng nêu trên.

## CV bullets (English)

Các bullet đã xuất riêng tại [`CV_BULLETS.md`](CV_BULLETS.md); chỉ dùng số liệu từ 9 lượt chạy chính thức, không dùng lượt dừng sớm.

## Lượt kiểm chứng 20 RPS ngày 13/12/2026 (giờ Việt Nam)

Đã hoàn tất 9 lượt đo 60 giây, ba lượt cho mỗi kiến trúc, tổng cộng **10.804 request thành công**, **0 lỗi**, **0 dropped iteration**. Raw summaries, raw k6 JSONL, CSV, biểu đồ, monitoring và báo cáo chi tiết nằm tại [results/20261212T174010Z/PERFORMANCE_REPORT_20RPS.md](results/20261212T174010Z/PERFORMANCE_REPORT_20RPS.md). Tên thư mục dùng UTC.

| Kiến trúc | Avg (ms) | P50 (ms) | P95 (ms) | P99 (ms) | Đạt mọi tiêu chí ở cả ba lượt |
|---|---:|---:|---:|---:|---|
| Baseline | 174,75 | 131,39 | 426,38 | 994,64 | Không |
| Redis Only | 103,05 | 93,00 | 129,29 | 256,35 | Có |
| Cloudflare + Redis | 123,69 | 182,18 | 215,65 | 243,77 | Không |

Các cột latency là trung vị thống kê từng lượt, không phải percentile gộp của toàn bộ request. Baseline lượt 2 có P95 508,81 ms. Cloudflare lượt 2 có P95 917,41 ms và P99 1.683,88 ms. **Không chạy 30 RPS** vì điều kiện tăng tải chưa đạt. Đây không phải phép đo khả năng chịu tải tối đa.

Redis HIT 3.602/3.602; Cloudflare HIT 3.588/3.601 (99,64%). Origin HTTP counter lần lượt là 3.601 / 3.603 / 13; MongoDB query counter là 7.202 / 0 / 0. Counter origin có thể gồm traffic ngoài benchmark. Backend không đổi process_start_time trong monitoring; probe hồi phục cuối trả 200.

Lượt Baseline đầu bị dừng sớm do request-count threshold đánh giá trước khi đủ 60 giây đo, đã được giữ nguyên với hậu tố `baseline-warm-r20-1.*`. Harness chỉ sửa ngưỡng này thành đánh giá cuối lượt; các guard lỗi, dữ liệu, auth, giới hạn 20 RPS và quota giữ nguyên. Lượt chạy lại dùng hậu tố `-rerun` và không ghi đè bằng chứng cũ. Kết quả benchmark 10 RPS công bố phía trên được giữ riêng.
