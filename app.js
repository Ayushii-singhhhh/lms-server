const express = require('express');
const cors = require('cors');
const helmet = require('helmet');
const env = require('./config/env');
const authRoutes = require('./routes/authRoutes');
const userRoutes = require('./routes/userRoutes');
const leadSourceRoutes = require('./routes/leadSourceRoutes');
const leadStageRoutes = require('./routes/leadStageRoutes');
const leadRoutes = require('./routes/leadRoutes');
const followUpRoutes = require('./routes/followUpRoutes');
const reportRoutes = require('./routes/reportRoutes');
const publicLeadRoutes = require('./routes/publicLeadRoutes');
const { notFoundHandler, errorHandler } = require('./middleware/errorHandler');
const { sendResponse } = require('./utils/response');

const app = express();
app.set('trust proxy', 1);

app.use(helmet());
// Mount public lead routes BEFORE global CORS/JSON so route-scoped CORS & 10kb limit apply strictly
app.use('/api/public', publicLeadRoutes);

app.use(
  cors({
    origin: true,
    credentials: true,
  })
);
// Allow 2MB JSON payload specifically for bulk CSV import; keep 10kb globally
app.use('/api/leads/import', express.json({ limit: '2mb' }));
const globalJsonParser = express.json({ limit: '10kb' });
app.use((req, res, next) => {
  if (req.originalUrl.startsWith('/api/leads/import')) {
    return next();
  }
  return globalJsonParser(req, res, next);
});

app.get('/api/health', (_req, res) => {
  return res.status(200).json({ success: true, message: 'ok' });
});

app.use('/api/auth', authRoutes);
app.use('/api/users', userRoutes);
app.use('/api/lead-sources', leadSourceRoutes);
app.use('/api/lead-stages', leadStageRoutes);
app.use('/api/leads', leadRoutes);
app.use('/api/follow-ups', followUpRoutes);
app.use('/api/reports', reportRoutes);

app.use(notFoundHandler);
app.use(errorHandler);

module.exports = app;
