import Result from "../models/results.js";
import { saveResult as saveResultService } from "../services/saveResult.js";
import { invalidateResultCache, readResultCache, writeResultCache } from "../services/resultCache.js";
import { recordMongoQuery } from "../monitoring/benchmarkMetrics.js";

// ── Cache keys ────────────────────────────────────────────────────
const CACHE_KEY = 'results:all:p1:l20';
const CACHE_TTL = 60 * 30;            // 30 phút — data xổ số chỉ update 1 lần/ngày

const filterCacheKey = (params) =>
  `results:filter:${JSON.stringify(params)}`;

const FILTER_CACHE_TTL      = 60 * 5;  // 5 phút — không có date cụ thể
const FILTER_DATE_CACHE_TTL = 60 * 60; // 60 phút — có date cụ thể (data cố định)

// ── Helper: parse pagination params ──────────────────────────────
function parsePagination(query) {
  const page  = Math.max(1, parseInt(query.page  || '1',  10));
  const limit = Math.min(50, Math.max(1, parseInt(query.limit || '20', 10)));
  const skip  = (page - 1) * limit;
  return { page, limit, skip };
}

// ── GET /api/results?page=1&limit=20 ─────────────────────────────
// Pagination để tránh dump toàn bộ collection → giảm Heap + Event Loop lag
export const getResults = async (req, res) => {
  try {
    const { page, limit, skip } = parsePagination(req.query);
    const cacheKey = `results:all:p${page}:l${limit}`;

    // 1. Thử cache
    const cached = await readResultCache(cacheKey, 'all', req);
    if (cached.hit) {
      return res.json(cached.value);
    }

    // 2. Cache miss → query MongoDB với limit
    recordMongoQuery('find');
    const dataQuery = Result.find().sort({ date: -1 }).skip(skip).limit(limit).lean(); // .lean() → plain JS object, nhẹ hơn Mongoose document
    recordMongoQuery('countDocuments');
    const totalQuery = Result.countDocuments();
    const [data, total] = await Promise.all([dataQuery, totalQuery]);

    const payload = {
      data,
      pagination: {
        page,
        limit,
        total,
        totalPages: Math.ceil(total / limit),
        hasNext: page * limit < total,
      },
    };

    await writeResultCache(cacheKey, CACHE_TTL, payload, req);

    // Cache-Control: client/CDN cache 5 phút, stale-while-revalidate thêm 1 phút
    res.set('Cache-Control', req.benchmarkRedisBypass
      ? 'private, no-store'
      : 'public, max-age=300, stale-while-revalidate=60');
    res.json(payload);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
};

// ── GET /api/results/filter?region=&date=&page=&limit= ────────────
export const getResultByRegion = async (req, res) => {
  try {
    const { region, date, page: pageQ, limit: limitQ } = req.query;
    const { page, limit, skip } = parsePagination({ page: pageQ, limit: limitQ });
    const cacheKey = filterCacheKey({ region, date, page, limit });

    const cached = await readResultCache(cacheKey, 'filter', req);
    if (cached.hit) {
      return res.json(cached.value);
    }

    const query = {};
    if (region) query.region = region;
    if (date)   query.date   = new Date(date);

    recordMongoQuery('find');
    const dataQuery = Result.find(query).sort({ date: -1 }).skip(skip).limit(limit).lean();
    recordMongoQuery('countDocuments');
    const totalQuery = Result.countDocuments(query);
    const [data, total] = await Promise.all([dataQuery, totalQuery]);

    const payload = {
      data,
      pagination: { page, limit, total, totalPages: Math.ceil(total / limit) },
    };

    const ttl = date ? FILTER_DATE_CACHE_TTL : FILTER_CACHE_TTL;
    await writeResultCache(cacheKey, ttl, payload, req);

    res.json(payload);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
};

// ── GET /api/results/filter-province?province=&date= ─────────────
export const getResultByProvince = async (req, res) => {
  try {
    const { province, date, page: pageQ, limit: limitQ } = req.query;
    const { page, limit, skip } = parsePagination({ page: pageQ, limit: limitQ });
    const cacheKey = filterCacheKey({ province, date, page, limit });

    const cached = await readResultCache(cacheKey, 'filter-province', req);
    if (cached.hit) {
      return res.json(cached.value);
    }

    const query = {};
    if (province) query["provinces.province"] = province;
    if (date)     query.date = new Date(date);

    recordMongoQuery('find');
    const dataQuery = Result.find(query).sort({ date: -1 }).skip(skip).limit(limit).lean();
    recordMongoQuery('countDocuments');
    const totalQuery = Result.countDocuments(query);
    const [data, total] = await Promise.all([dataQuery, totalQuery]);

    const payload = {
      data,
      pagination: { page, limit, total, totalPages: Math.ceil(total / limit) },
    };

    const ttl = date ? FILTER_DATE_CACHE_TTL : FILTER_CACHE_TTL;
    await writeResultCache(cacheKey, ttl, payload, req);

    res.json(payload);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
};

// ── POST /api/results ─────────────────────────────────────────────
export const createResult = async (req, res) => {
  try {
    recordMongoQuery('create');
    const newData = await Result.create(req.body);

    // Xóa cache sau khi tạo record mới (giống PUT)
    const deleted = await invalidateResultCache('results:*');
    console.log(`[cache] POST /results → invalidated ${deleted} keys`);

    res.status(201).json(newData);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
};

// ── PUT /api/results ──────────────────────────────────────────────
export const saveResult = async (req, res) => {
  try {
    const { date, region, provinces } = req.body;
    const result = await saveResultService({ date, region, provinces });

    // Xóa tất cả cache liên quan khi có data mới
    // Dùng SCAN thay cho KEYS để tránh block Redis
    const deleted = await invalidateResultCache('results:*');
    console.log(`[cache] PUT /results → invalidated ${deleted} keys`);

    res.json(result);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
};
