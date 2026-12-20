import mongoose from 'mongoose';

import { RoomVerificationZod, type VerificationTarget, VerifyRoomZod } from '@repo/types';

import { connection } from './connection';

const schema = new mongoose.Schema(
    {
        ownerId: { type: String, required: true },
        drawingId: { type: String, required: true },
        blueprintId: { type: String, required: true },
        roomId: { type: String, required: true },
        revision: { type: String, required: true },
        provider: { type: String, required: true, enum: VerifyRoomZod.shape.provider.options },
        startedAt: { type: Date, default: Date.now },
        result: { type: mongoose.Schema.Types.Mixed, default: null },
    },
    { versionKey: false, bufferCommands: false },
);
schema.index({ ownerId: 1, drawingId: 1, blueprintId: 1, roomId: 1, revision: 1, startedAt: -1 });

type StoredRun = mongoose.InferSchemaType<typeof schema>;
export const VerificationModel = connection.modelNames().includes('Verification')
    ? connection.model<StoredRun>('Verification')
    : connection.model<StoredRun>('Verification', schema, 'verifications');

export async function latest({ ownerId, target }: { ownerId: string; target: VerificationTarget }) {
    const { id, blueprintId, roomId, revision } = target;
    const run = await VerificationModel.findOne({ ownerId, drawingId: id, blueprintId, roomId, revision, result: { $ne: null } })
        .sort({ startedAt: -1, _id: -1 })
        .lean();
    return run ? RoomVerificationZod.parse({ ...run.result, runId: run._id.toHexString() }) : null;
}
