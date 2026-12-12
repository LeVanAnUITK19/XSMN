# Kết quả benchmark production 20 RPS

Workload: một GET/iteration, 60 giây/lượt, 3 lượt/kiến trúc, warm cache, 50 VU cấp trước/100 VU tối đa, cùng máy Windows tại Việt Nam. Render Free Singapore, một instance; backend commit `1748a92bfea8c3cdd444ca175ca99e163bf33bf3`. TTL Cloudflare quan sát: 300 giây. VU không đại diện cho số người dùng.

Các latency trong bảng là trung vị thống kê từng lượt của request thành công; error rate giữ toàn bộ lỗi. Throughput tính request đo được/60 giây; tốc độ counter k6 bao gồm setup/teardown không dùng để đánh giá tải mục tiêu.

| Kiến trúc | Lượt | Requests | Thành công | Lỗi | Avg ms | P50 ms | P95 ms | P99 ms | Origin requests | Mongo queries | Dropped | Đạt toàn bộ tiêu chí |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---|
| baseline | 3/3 | 3601 | 3601 | 0 | 174.75 | 131.39 | 426.38 | 994.64 | 3601 | 7202 | 0 | Chưa/không |
| redis-only | 3/3 | 3602 | 3602 | 0 | 103.05 | 93.00 | 129.29 | 256.35 | 3603 | 0 | 0 | Có |
| full-optimization | 3/3 | 3601 | 3601 | 0 | 123.69 | 182.18 | 215.65 | 243.77 | 13 | 0 | 0 | Chưa/không |

Chi tiết từng lượt: [comparison.csv](comparison.csv). Raw JSONL ghi cả HTTP timings, status và error_code; summary/log/exit code của mỗi lượt được giữ riêng.

- baseline: Redis bypass; edge HIT không áp dụng; tổng origin payload đo được 3088823 byte.
- redis-only: Redis HIT 3602/3602; edge HIT không áp dụng; tổng origin payload đo được 3086820 byte.
- full-optimization: Redis HIT 13/13; edge HIT 3588/3601; tổng origin payload đo được 10787 byte.

Giới hạn: counter backend tính trên một process và có thể gồm traffic health/background không thuộc benchmark. Payload origin lấy từ counter ứng dụng, không tương đương toàn bộ bandwidth billing. Không có tương quan đầy đủ giữa cache status và latency từng request.

Lượt Baseline ban đầu bị dừng do ngưỡng tổng request đánh giá sớm khi warm-up còn nằm trong đồng hồ delayAbortEval: 1159 request hoàn thành, 0 lỗi và 0 dropped. Evidence giữ nguyên tại baseline-warm-r20-1.*; lượt chạy lại có hậu tố -rerun. Bản sửa chỉ chuyển ngưỡng số request sang đánh giá cuối lượt; không retry request đo, không bỏ lỗi mạng, không thay production. Lượt bị dừng không dùng tạo CV claims.

Tiêu chí tăng 30 RPS: mọi lượt chính thức ở cả ba kiến trúc phải đạt avg <300 ms, P95 <500 ms, P99 <1500 ms, lỗi <1%, dropped=0, đủ >=99% request, dữ liệu đúng, không restart hay bất ổn tài nguyên. Khi chưa đạt không tăng tải.

Kết luận: 10,804 request đo qua 9 lượt hoàn chỉnh; 0 lỗi và 0 dropped iteration. Mỗi lượt đạt 20,00–20,02 request/giây; một số lượt có 1201 thay vì 1200 do biên lịch constant-arrival-rate. Redis đạt mọi tiêu chí ở cả ba lượt. Baseline lượt 2 có P95 508,81 ms; Cloudflare lượt 2 có P95 917,41 ms và P99 1683,88 ms. Không chạy 30 RPS vì chưa đạt điều kiện tăng tải.

Redis giảm P95 trung vị từng lượt 69.68% so với Baseline của cùng lượt benchmark này. Cloudflare edge HIT 3588/3601 = 99.64%. Origin HTTP counter giảm 99.64%; counter gồm cả traffic ngoài benchmark nếu có. Mongo query counter: Baseline 7202, Redis 0, Cloudflare 0 trong các cửa sổ warm-cache.

Bằng chứng tài nguyên: 90 mẫu, 0 probe lỗi; process_start_time giữ nguyên; RSS tối đa 79.1 MiB, CPU tối đa theo chênh counter 0.102 core / giới hạn 0,15 core. Đây là mẫu định kỳ, không phải peak liên tục.

Lượt Cloudflare chậm vẫn có 1193/1200 edge HIT (99,42%); http_req_receiving P95 khoảng 600,61 ms, http_req_waiting P95 khoảng 333,56 ms (built-in metrics gồm warm-up/metrics scrapes). Vì vậy cache miss không giải thích toàn bộ tail latency; chưa có bằng chứng quy lỗi cho backend. K6 HTTP duration không bao gồm DNS/TCP/TLS; các timing đó được giữ trong raw để xem riêng. Curl/Schannel trong môi trường runner lỗi SEC_E_NO_CREDENTIALS trước HTTP; Node fetch và k6 vẫn hoạt động. Không retry request đo hiệu năng.

Thứ tự hoàn chỉnh: Redis1, Cloudflare1, Baseline1-rerun, Redis2, Cloudflare2, Baseline2, Redis3, Cloudflare3, Baseline3. Khoảng nghỉ tối thiểu 30 giây giữa lượt; cache không purge/reset. Lượt Redis1 dùng bản script trước thay đổi cách đánh giá cuối lượt của request-count threshold; toàn bộ logic workload, validation và metric giữ nguyên. Không so trực tiếp kết quả này với 10 RPS như một thay đổi riêng của TTL: rate khác, ngày khác và runtime có thể khác.

[Biểu đồ P95](latency-20rps.svg) · [Raw comparison](comparison.json) · [Tài nguyên](resource-summary.json)

## Bản công bố và tái lập

Raw k6 JSONL được nén gzip không mất dữ liệu khi công bố; từng file `.raw.jsonl.gz` giải nén lại đúng byte của bản gốc. `evidence-manifest.json` ghi SHA-256 của file công bố và SHA-256/size bản JSONL giải nén. Raw summary, lỗi dừng sớm, exit code, timing và monitoring được giữ nguyên. Quota tài khoản, file tiến độ tạm và script tổng hợp tạm không nằm trong bản công bố.

`run-config.json` là kế hoạch ghi trước test, gồm 10.800 request đo dự kiến và trạng thái token lúc chuẩn bị. Thực tế có 10.804 request hoàn chỉnh và thêm 1.159 request hoàn thành ở lượt dừng sớm, tổng 11.963 request đo đã hoàn thành qua 10 lần chạy k6. Warm-up, readiness và monitoring nằm ngoài số đo này. Lượt chạy lại làm vượt budget dự kiến 11.100 HTTP request của kế hoạch ban đầu; tổng HTTP request k6 thực tế được ghi trong manifest, vẫn dưới giới hạn cố định 20.000 của production runner. Không diễn giải lại kế hoạch ban đầu thành kết quả thực tế.

Tái lập workload bằng `run-benchmark.sh` và cấu hình production trong [hướng dẫn benchmark](../../README.md), với `LOAD_PROFILES=20:60s`, `REPEATS=3`, `PREALLOCATED_VUS=50`, `MAX_VUS=100`, `RECOVERY_SECONDS=30`, cùng dataset production đã lưu. Phải xác nhận quota, phiên bản backend, token mới và được phép chạy production trước khi thực thi. Không dùng bản token từ lượt cũ. Lượt công bố này được điều phối từng cell bằng k6 trực tiếp theo thứ tự đã ghi phía trên; runner chuẩn giữ workload/validation tương đương nhưng thứ tự bắt đầu là Baseline.
