import { tracked } from '@trpc/server';
import { z } from 'zod';

import {
    AcknowledgeCanvasActionZod,
    AdjustDrawingPpmZod,
    AskDrawingZod,
    CanvasActionAcknowledgmentZod,
    CanvasStateZod,
    DeleteEntityZod,
    DetectDrawingZod,
    DrawingIdZod,
    DrawingSummaryZod,
    DrawingTraceInputZod,
    DrawingZod,
    RenameDrawingZod,
    ReviewDrawingContextZod,
    ReviewRoomZod,
    RoomVerificationZod,
    SaveCanvasZod,
    StopDrawingChatZod,
    UpdateDrawingUploadZod,
    UpdateEntityClassZod,
    VerificationModeZod,
    VerificationSettingsZod,
    VerificationTargetZod,
    VerifyRoomZod,
} from '@repo/types';

import { $$calibrationService } from '../../services/calibration/calibration.service';
import { $$chatService } from '../../services/chat/chat.service';
import { $$canvasService } from '../../services/drawings/canvas.service';
import { $$drawingService } from '../../services/drawings/drawing.service';
import { $$entityService } from '../../services/drawings/entity.service';
import { $$verificationService } from '../../services/inference/verification.service';
import { $$contextService } from '../../services/processing/context.service';
import { $$processingService } from '../../services/processing/processing.service';
import { protectedProcedure, t } from '../../shared/trpc';
import { scanCommentsRouter } from './comment.router';

export const drawingRouter = t.router({
    adjustPpm: protectedProcedure
        .input(AdjustDrawingPpmZod)
        .output(DrawingZod)
        .mutation(({ input, ctx }) => $$calibrationService.adjustPpm({ input, ownerId: ctx.user.id })),
    acknowledgeCanvasAction: protectedProcedure
        .input(AcknowledgeCanvasActionZod)
        .output(CanvasActionAcknowledgmentZod)
        .mutation(({ input, ctx }) => $$canvasService.acknowledgeCanvasAction({ input, ownerId: ctx.user.id })),
    trace: protectedProcedure.input(DrawingTraceInputZod).subscription(async function* ({ input, ctx, signal }) {
        for await (const event of $$chatService.trace({ input, ownerId: ctx.user.id, signal })) yield tracked(String(event.sequence), event);
    }),
    reviewContext: protectedProcedure
        .input(ReviewDrawingContextZod)
        .output(DrawingZod)
        .mutation(({ input, ctx }) => $$contextService.reviewContext({ input, ownerId: ctx.user.id })),
    comments: scanCommentsRouter,
    deleteEntity: protectedProcedure
        .input(DeleteEntityZod)
        .output(DrawingZod)
        .mutation(({ input, ctx }) => $$entityService.deleteEntity({ input, ownerId: ctx.user.id })),
    updateEntityClass: protectedProcedure
        .input(UpdateEntityClassZod)
        .output(DrawingZod)
        .mutation(({ input, ctx }) => $$entityService.updateEntityClass({ input, ownerId: ctx.user.id })),
    updateUpload: protectedProcedure
        .input(UpdateDrawingUploadZod)
        .output(DrawingZod)
        .mutation(({ input, ctx }) => $$drawingService.updateUpload({ input, ownerId: ctx.user.id })),
    rename: protectedProcedure
        .input(RenameDrawingZod)
        .output(DrawingZod)
        .mutation(({ input, ctx }) => $$drawingService.rename({ input, ownerId: ctx.user.id })),
    getCanvas: protectedProcedure
        .input(DrawingIdZod)
        .output(CanvasStateZod)
        .query(({ input, ctx }) => $$canvasService.getCanvas({ input, ownerId: ctx.user.id })),
    saveCanvas: protectedProcedure
        .input(SaveCanvasZod)
        .output(CanvasStateZod)
        .mutation(({ input, ctx }) => $$canvasService.saveCanvas({ input, ownerId: ctx.user.id })),
    list: protectedProcedure.output(z.array(DrawingSummaryZod)).query(({ ctx }) => $$drawingService.list({ ownerId: ctx.user.id })),
    create: protectedProcedure.output(DrawingZod).mutation(({ ctx }) => $$drawingService.create({ ownerId: ctx.user.id })),
    get: protectedProcedure
        .input(DrawingIdZod)
        .output(DrawingZod)
        .query(({ input, ctx }) => $$drawingService.get({ id: input.id, ownerId: ctx.user.id })),
    verificationSettings: protectedProcedure
        .input(VerificationTargetZod)
        .output(VerificationSettingsZod)
        .query(({ input, ctx }) => $$verificationService.settings({ target: input, ownerId: ctx.user.id })),
    setVerificationMode: protectedProcedure
        .input(VerificationModeZod)
        .output(VerificationModeZod)
        .mutation(({ input, ctx }) => $$verificationService.setMode({ mode: input, ownerId: ctx.user.id })),
    reviewRoom: protectedProcedure
        .input(ReviewRoomZod)
        .output(DrawingZod)
        .mutation(({ input, ctx }) => $$verificationService.reviewRoom({ input, ownerId: ctx.user.id })),
    verifyRoom: protectedProcedure
        .input(VerifyRoomZod)
        .output(RoomVerificationZod)
        .mutation(({ input, ctx, signal }) => $$verificationService.verifyRoom({ input, ownerId: ctx.user.id, signal })),
    detect: protectedProcedure
        .input(DetectDrawingZod)
        .output(DrawingZod)
        .mutation(({ input, ctx }) => $$processingService.enqueueDrawing({ id: input.id, page: input.page, ownerId: ctx.user.id })),
    analyze: protectedProcedure
        .input(DrawingIdZod.extend({ retryPpm: z.boolean().optional() }))
        .output(DrawingZod)
        .mutation(({ input, ctx }) => $$processingService.enqueueDrawing({ id: input.id, retryPpm: input.retryPpm, ownerId: ctx.user.id })),
    stop: protectedProcedure
        .input(StopDrawingChatZod)
        .output(DrawingZod)
        .mutation(({ input, ctx }) => $$chatService.stop({ input, ownerId: ctx.user.id })),
    ask: protectedProcedure
        .input(AskDrawingZod)
        .output(DrawingZod)
        .mutation(({ input, ctx }) => $$chatService.ask({ input, ownerId: ctx.user.id })),
});
