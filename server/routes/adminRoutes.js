import express from "express";
import {
  getCurrentAdmin, getDashboardStats, listUsers, getUserDetails, listUserInterviews,
} from "../controllers/adminController.js";
import authMiddleware from "../middleware/authMiddleware.js";
import requireAdmin from "../middleware/requireAdmin.js";
import { accountStatusResponsePolicy, registerAccountStatusRoutes } from "./accountStatusRoutes.js";

const router = express.Router();

router.use(accountStatusResponsePolicy);
router.use(["/dashboard/stats", "/users"], (_req, res, next) => {
  res.set("Cache-Control", "no-store");
  next();
});
router.use(authMiddleware, requireAdmin);

router.get("/me", getCurrentAdmin);
router.get("/dashboard/stats", getDashboardStats);
router.get("/users", listUsers);
router.get("/users/:userId", getUserDetails);
router.get("/users/:userId/interviews", listUserInterviews);
registerAccountStatusRoutes(router);
router.use("/users", (error, _req, res, next) => {
  if (!(error instanceof URIError) || error.status !== 400) return next(error);
  return res.status(400).json({ success: false, message: "Invalid administrator user request." });
});

export default router;
