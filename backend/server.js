import express from 'express';
import dotenv from 'dotenv';
import cors from 'cors';
import compression from 'compression';
import { connectDB } from './src/config/db.js';
import resultRoutes from './src/routes/result_route.js';
import register from './src/monitoring/metrics.js';
import { metricsMiddleware, metricsAuthMiddleware } from './src/monitoring/metricsMiddleware.js';
import { benchmarkStagingEnabled, productionRedisBypassMiddleware } from './src/config/benchmark.js';
import benchmarkRoutes from './src/routes/benchmark_route.js';

dotenv.config();

const app = express();

app.use(cors());
// Measure response body bytes before compression wraps res.write/res.end.
app.use(metricsMiddleware);
// Nén gzip tất cả response >= 1KB — giảm ~70-80% bandwidth
app.use(compression());
app.use(express.json());

// Kết nối DB
await connectDB(process.env.MONGODB_CONNECTIONSTRING);

// API routes
// A benchmark bypass is honored only for a token-authenticated, allowlisted GET.
// Requests without the explicit benchmark header follow their normal cache path.
app.use('/api/results', productionRedisBypassMiddleware);
app.use('/api/results', resultRoutes);
// Cache controls exist only on explicitly marked staging deployments.
if (benchmarkStagingEnabled) app.use('/api/benchmark', benchmarkRoutes);

// Prometheus scrape endpoint
// metricsAuthMiddleware kiểm tra METRICS_TOKEN nếu được set
app.get('/metrics', metricsAuthMiddleware, async (_req, res) => {
  res.set('Content-Type', register.contentType);
  res.end(await register.metrics());
});

const PORT = process.env.PORT || 3000;
app.listen(PORT, '0.0.0.0', () => {
  console.log(`Server running on port ${PORT}`);
});
