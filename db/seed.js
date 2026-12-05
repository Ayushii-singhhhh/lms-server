const bcrypt = require('bcrypt');
const env = require('../config/env');
const { ROLES, BCRYPT_SALT_ROUNDS } = require('../config/constants');
const { connectDB, disconnectDB } = require('./connection');
const User = require('../models/User');

async function seedAdmin() {
  const { name, email, phone, password } = env.adminSeed;

  if (!name || !email || !password) {
    console.error('FATAL: ADMIN_NAME, ADMIN_EMAIL, and ADMIN_PASSWORD must be set in .env');
    process.exit(1);
  }

  await connectDB(env.mongodbUri);

  try {
    const existingAdmin = await User.findOne({
      $or: [{ email }, { role: ROLES.ADMIN }],
    });

    if (existingAdmin) {
      console.log(`Admin already exists (${existingAdmin.email}). Skipping seed.`);
      return;
    }

    const passwordHash = await bcrypt.hash(password, BCRYPT_SALT_ROUNDS);

    const admin = await User.create({
      name,
      email,
      phone: phone || null,
      passwordHash,
      role: ROLES.ADMIN,
      isActive: true,
    });

    console.log(`Initial admin seeded successfully: ${admin.email}`);
  } finally {
    await disconnectDB();
  }
}

seedAdmin().catch((error) => {
  console.error('Seed failed:', error.message);
  process.exit(1);
});
