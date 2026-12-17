import { config } from "dotenv";
config({ override: true });
import { createDb } from "../src/runtime";
import { hash } from "bcryptjs";

const connectionString = process.env.DATABASE_URL;
const email = process.env.ADMIN_EMAIL?.trim().toLowerCase();
const phone = process.env.ADMIN_PHONE?.replace(/[\s\-+]/g, "") || null;
const password = process.env.ADMIN_PASSWORD;
const resetPassword = process.argv.includes("--reset-password");

if (!connectionString || !email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
  throw new Error("Set DATABASE_URL and ADMIN_EMAIL in backend/.env before seeding.");
}

const handle = createDb(connectionString, { max: 2 });
const prisma = handle.prisma;

try {
  const existingEmail = await prisma.user.findUnique({ where: { email } });
  if (existingEmail && existingEmail.role !== "admin") {
    throw new Error("ADMIN_EMAIL is already assigned to an account.");
  }
  if (existingEmail) {
    if (resetPassword) {
      if (!password || password.length < 12 || password === "ChangeMe-12345")
        throw new Error("Set a unique ADMIN_PASSWORD of at least 12 characters before resetting the administrator password.");
      await prisma.user.update({
        where: { id: existingEmail.id },
        data: { password_hash: await hash(password, 12) },
      });
      console.log("Administrator password reset.");
    } else {
      console.log("Administrator is already configured.");
    }
  } else {
    const admins = await prisma.user.findMany({ where: { role: "admin" }, take: 2 });
    if (admins.length) {
      if (admins.length === 1 && !admins[0].email) {
        await prisma.user.update({ where: { id: admins[0].id }, data: { email } });
        console.log("Administrator email configured.");
      } else {
        throw new Error("An administrator already exists; refusing to create another.");
      }
    } else {
      if (!password) throw new Error("Set ADMIN_PASSWORD in backend/.env before creating the first administrator.");
      if (password.length < 12 || password === "ChangeMe-12345")
        throw new Error("Set a unique ADMIN_PASSWORD of at least 12 characters before creating the first administrator.");
      if (phone && await prisma.user.findUnique({ where: { phone }, select: { id: true } })) {
        throw new Error("ADMIN_PHONE is already assigned to an account.");
      }
      await prisma.user.create({
        data: {
          name: process.env.ADMIN_NAME || "Admin",
          email,
          phone,
          password_hash: await hash(password, 12),
          role: "admin",
        },
      });
      console.log("Administrator created.");
    }
  }
} finally {
  await handle.close();
}
