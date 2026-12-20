import { CommentCreateZod, CommentDeleteResultZod, CommentDeleteZod, CommentListZod, ScanCommentsZod, ScanCommentZod } from '@repo/types';

import { $$commentService } from '../../services/drawings/comment.service';
import { protectedProcedure, t } from '../../shared/trpc';

export const scanCommentsRouter = t.router({
    list: protectedProcedure
        .input(CommentListZod)
        .output(ScanCommentsZod)
        .query(({ input, ctx }) => $$commentService.list({ input, ownerId: ctx.user.id })),
    delete: protectedProcedure
        .input(CommentDeleteZod)
        .output(CommentDeleteResultZod)
        .mutation(({ input, ctx }) => $$commentService.remove({ input, ownerId: ctx.user.id })),
    create: protectedProcedure
        .input(CommentCreateZod)
        .output(ScanCommentZod)
        .mutation(({ input, ctx }) => $$commentService.create({ input, ownerId: ctx.user.id, email: ctx.user.email })),
});
