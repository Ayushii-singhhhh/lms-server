const dns = require('dns');
dns.setServers(['8.8.8.8', '1.1.1.1']);

const mongoose = require('mongoose');
const env = require('../config/env');

mongoose.set('sanitizeFilter', true);

/**
 * Connect to MongoDB. Exits the process if the connection fails so the server never starts without a DB.
 * @param {string} [uri]
 */
async function connectDB(uri = env.mongodbUri) {
  if (!uri) {
    console.error('FATAL: MONGODB_URI is missing in environment variables.');
    process.exit(1);
  }

  try {
    await mongoose.connect(uri);
    console.log(`MongoDB connected: ${mongoose.connection.name}`);
  } catch (error) {
    console.error('FATAL: MongoDB connection failed:', error.message);
    process.exit(1);
  }
}

async function disconnectDB() {
  if (mongoose.connection.readyState !== 0) {
    await mongoose.disconnect();
  }
}

module.exports = {
  connectDB,
  disconnectDB,
};