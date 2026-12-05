const env = require('./config/env');
const { connectDB } = require('./db/connection');
const app = require('./app');

async function startServer() {
  await connectDB(env.mongodbUri);

  app.listen(env.port, () => {
    console.log(`LMS Backend running on port ${env.port} (${env.nodeEnv})`);
  });
}

startServer();
