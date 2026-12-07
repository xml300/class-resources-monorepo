import { Router } from "express";
import { requireAdmin } from "../middleware/auth.js";
import { adminGithubRouter } from "./admin/github.js";
import { adminDaysRouter } from "./admin/days.js";
import { adminResourcesRouter } from "./admin/resources.js";
import { adminMiniProjectsRouter } from "./admin/miniProjects.js";
import { adminMiscRouter } from "./admin/misc.js";

export const adminRouter = Router();

adminRouter.use(requireAdmin);
adminRouter.use(adminGithubRouter);
adminRouter.use(adminDaysRouter);
adminRouter.use(adminResourcesRouter);
adminRouter.use(adminMiniProjectsRouter);
adminRouter.use(adminMiscRouter);
