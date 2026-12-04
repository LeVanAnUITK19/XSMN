import Result from "../models/results.js";
import { recordMongoQuery } from "../monitoring/benchmarkMetrics.js";

export const saveResult = async ({ date, region, provinces }) => {
  recordMongoQuery('updateOne');
  return await Result.updateOne(
    { date, region },
    {
      $set: {
        date,
        region,
        provinces
      }
    },
    { upsert: true }
  );
};
