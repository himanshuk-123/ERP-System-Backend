const express = require('express');
const cors = require('cors');
const helmet = require('helmet');
const morgan = require('morgan');
const env = require('./config/env');
const { checkConnection } = require('./config/db');
const apiRoutes = require('./routes/apiRoutes');
const { errorHandler, notFoundHandler } = require('./middleware/errorHandler');

function createApp() {
  const app = express();

  app.use(helmet());
  app.use(cors());
  app.use(
    express.json({
      limit: '2mb',
      verify: (req, _res, buf) => {
        req.rawBody = buf;
      },
    })
  );

  if (env.nodeEnv !== 'test') {
    app.use(morgan('dev'));
  }

  app.get('/privacy-policy', (_req, res) => {
    res.type('html').send(`<!doctype html>
<html lang="en">
  <head><meta charset="utf-8"><title>FreshBasket Grocery ERP - Privacy Policy</title></head>
  <body style="font-family: sans-serif; max-width: 720px; margin: 40px auto; line-height: 1.6;">
    <h1>FreshBasket Grocery ERP - Privacy Policy</h1>
    <p>FreshBasket Grocery ERP processes WhatsApp messages strictly to handle authorized grocery store inventory, POS billing, wastage tracking, and accounting queries.</p>
  </body>
</html>`);
  });

  app.get('/data-deletion', (_req, res) => {
    res.type('html').send(`<!doctype html>
<html lang="en">
  <head><meta charset="utf-8"><title>FreshBasket Grocery ERP - Data Deletion</title></head>
  <body style="font-family: sans-serif; max-width: 720px; margin: 40px auto; line-height: 1.6;">
    <h1>FreshBasket Grocery ERP - Data Deletion Instructions</h1>
    <p>Contact your store administrator to remove your linked WhatsApp phone number and session logs.</p>
  </body>
</html>`);
  });

  app.get('/health', async (_req, res) => {
    try {
      const dbStatus = await checkConnection();
      res.json({ success: true, service: 'grocery-erp', db: dbStatus });
    } catch (err) {
      res.status(503).json({
        success: false,
        service: 'grocery-erp',
        db: {
          ok: false,
          client: env.dbClient,
          ...(env.isProduction ? {} : { error: err.message }),
        },
      });
    }
  });

  app.use('/api/v1', apiRoutes);
  app.use(notFoundHandler);
  app.use(errorHandler);

  return app;
}

module.exports = { createApp };
