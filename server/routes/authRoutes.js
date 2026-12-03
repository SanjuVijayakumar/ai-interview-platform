import express from "express";
import { loginUser, registerUser, updateUserProfile } from "../controllers/authController.js";
import authMiddleware from "../middleware/authMiddleware.js";
import { createLoginRateLimit } from "../middleware/loginRateLimit.js";
import User from "../models/User.js";

const router = express.Router();

// POST /api/auth/register
router.post("/register", registerUser);

// POST /api/auth/login
router.post("/login", createLoginRateLimit(), loginUser);

// GET /api/auth/profile - (protectd route)
router.get("/profile", authMiddleware, async (req, res) => {
  try {
    const user = await User.findById(req.user.userId).select(
      "-password"
    );

    if (!user) {
      return res.status(404).json({
        success: false,
        message: "User not found",
      });
    }

    return res.status(200).json({
      success: true,
      message: "Profile retrieved successfully",
      user: {
        id: user._id,
        name: user.name,
        email: user.email,
        role: user.role,
        skills: user.skills,
        experience: user.experience,
        targetRole: user.targetRole,
      },
    });
  } catch (error) {
    console.error("Get profile error:", error.message);

    return res.status(500).json({
      success: false,
      message: "Internal server error while retrieving profile",
    });
  }
});

router.patch("/profile", authMiddleware, updateUserProfile);

export default router;
