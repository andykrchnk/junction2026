import { GridFSBucket } from 'mongodb';

import { database } from './connection';

export const blueprintFiles = new GridFSBucket(database, { bucketName: 'blueprints' });
