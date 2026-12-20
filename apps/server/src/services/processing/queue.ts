import { z } from 'zod';

import { MongoIdZod } from '@repo/types';

export const DRAWING_JOB = 'process-blueprint';
export const QUEUE_COLLECTION = 'drawingJobs';
export const JobDataZod = z.object({ drawingId: MongoIdZod, runId: z.string().uuid(), page: z.number().int().positive() });
