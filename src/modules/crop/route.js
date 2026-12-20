/**
 * Crop routes (module/crop) - registered with FULL paths; routes/index.js
 * mounts this router at the /api root.
 *
 * GET    /api/crops?active=true|false   public list (dropdowns + admin table)
 * POST   /api/crops                     admin create
 * PATCH  /api/crops/:id                 admin update / activate / deactivate
 * DELETE /api/crops/:id                 admin delete (only if unused)
 *
 * Access control: public read; verifyToken + verifyAdmin for writes (7.4).
 */
import express from "express";

import verifyToken from "../../middlewares/verifyToken.js";
import { verifyAdmin } from "../../middlewares/verifyRole.js";
import * as cropController from "./controller.js";

const router = express.Router();

router.get("/crops", cropController.list);
router.post("/crops", verifyToken, verifyAdmin, cropController.create);
router.patch("/crops/:id", verifyToken, verifyAdmin, cropController.update);
router.delete("/crops/:id", verifyToken, verifyAdmin, cropController.remove);

export default router;
