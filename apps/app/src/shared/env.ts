import { z } from 'zod';

export const Env = z.object({ VITE_TLDRAW_LICENSE_KEY: z.string().optional() }).parse({ VITE_TLDRAW_LICENSE_KEY: import.meta.env.VITE_TLDRAW_LICENSE_KEY });
