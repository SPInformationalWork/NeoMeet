import { User } from "../models/user.model.js";

export const authenticateToken = async (req, res, next) => {
  const token = req.body.token || req.query.token;

  if (!token) {
    return res.status(401).json({ message: "Authentication token required" });
  }

  try {
    const user = await User.findOne({ token });
    if (!user) {
      return res.status(401).json({ message: "Invalid or expired token" });
    }
    req.user = user;
    next();
  } catch (error) {
    return res.status(500).json({ message: "Authentication failed" });
  }
};
