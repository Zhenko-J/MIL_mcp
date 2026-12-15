import { z } from 'zod';

// Lenient schemas (passthrough): the internal API may add fields without notice.
// Only the fields used by the server are typed. See docs/endpoints.md §3.

export const ELEMENT_TYPES = [
  'ALIAS', 'BOARD', 'COLUMN', 'CARD', 'LINK', 'LINE', 'IMAGE', 'FILE', 'COMMENT_THREAD', 'TASK_LIST',
  'TASK', 'CLONE', 'SKETCH', 'ANNOTATION', 'COLOR_SWATCH', 'DOCUMENT', 'TABLE', 'SKELETON', 'UNKNOWN',
] as const;

export const SECTIONS = ['CANVAS', 'INBOX', 'TRASH', 'DELETED', 'ATTACHED', 'QUICK_NOTES'] as const;

/**
 * Position coordinate. Some old elements store it as text (`"x": "12"`): numeric text
 * is converted, any other value (empty text, null, object) is ignored instead of failing the whole board.
 */
const Coordinate = z.preprocess((v) => {
  if (typeof v === 'number') return Number.isFinite(v) ? v : undefined;
  if (typeof v === 'string' && v.trim() !== '') {
    const n = Number(v);
    return Number.isFinite(n) ? n : undefined;
  }
  return undefined;
}, z.number().optional());

export const PositionSchema = z
  .object({ x: Coordinate, y: Coordinate, score: Coordinate, index: Coordinate })
  .passthrough();

export const LocationSchema = z
  .object({
    parentId: z.string().optional(),
    section: z.string().optional(),
    position: PositionSchema.optional(),
    rootBoard: z.boolean().optional(),
  })
  .passthrough();

/** ProseMirror document (rich text of notes and captions). */
export interface PmNode {
  type: string;
  text?: string;
  attrs?: Record<string, unknown>;
  marks?: { type: string; attrs?: Record<string, unknown> }[];
  content?: PmNode[];
}

export const PmNodeSchema: z.ZodType<PmNode> = z.lazy(() =>
  z
    .object({
      type: z.string(),
      text: z.string().optional(),
      attrs: z.record(z.string(), z.unknown()).optional(),
      marks: z.array(z.object({ type: z.string(), attrs: z.record(z.string(), z.unknown()).optional() }).passthrough()).optional(),
      content: z.array(PmNodeSchema).optional(),
    })
    .passthrough(),
);

export const ElementSchema = z
  .object({
    id: z.string(),
    elementType: z.string(),
    location: LocationSchema.optional(),
    content: z.record(z.string(), z.unknown()).default({}),
    meta: z
      .object({ createdTime: z.number().optional(), modifiedTime: z.number().optional(), creator: z.string().optional() })
      .passthrough()
      .optional(),
  })
  .passthrough();
export type Element = z.infer<typeof ElementSchema>;

export const ElementsResponseSchema = z
  .object({
    elements: z.record(z.string(), ElementSchema).default({}),
    errors: z.record(z.string(), z.unknown()).default({}),
  })
  .passthrough();
export type ElementsResponse = z.infer<typeof ElementsResponseSchema>;

export const LinkUnfurlSchema = z
  .object({
    link: z.object({ url: z.string(), title: z.string().optional() }).passthrough().optional(),
    provider: z.record(z.string(), z.unknown()).optional(),
    mediaType: z.string().optional(),
    image: z.record(z.string(), z.unknown()).optional(),
    description: z.string().optional(),
  })
  .passthrough();
export type LinkUnfurl = z.infer<typeof LinkUnfurlSchema>;

/** Response of `POST /api/elements/attachments/presign` (image upload). */
export const PresignResponseSchema = z.object({ presignedUrl: z.url() }).passthrough();

/** `GET users/me`: only the useful ids are read; the raw response contains sensitive data. */
export const UsersMeSchema = z.object({ user: z.object({ _id: z.string(), rootBoardId: z.string() }).passthrough() }).passthrough();
