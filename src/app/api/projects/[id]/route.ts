import { deleteProject, openProject } from '@/server/harness';
import { handle, requireSameSite } from '@/server/http';

type Ctx = { params: Promise<{ id: string }> };

export const GET = (req: Request, { params }: Ctx) => handle(req, async (who) =>
  Response.json(openProject((await params).id, who)));

export const DELETE = (req: Request, { params }: Ctx) => handle(req, async (who) => {
  requireSameSite(req);
  deleteProject((await params).id, who);
  return new Response(null, { status: 204 });
});
