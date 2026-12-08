const productRepo = require('../repositories/productRepository');
const ledgerRepo = require('../repositories/ledgerRepository');
const { todayLocal, addDaysYmd } = require('../utils/dates');

class ReportService {
  async getExpiringLots({ storeId, days = 30, asOfDate = todayLocal() }) {
    return productRepo.findExpiringLots({
      storeId,
      fromDate: asOfDate,
      toDate: addDaysYmd(asOfDate, Number(days)),
    });
  }

  async getLowStock(storeId) {
    return productRepo.findLowStock(storeId);
  }

  async getWastageLog(storeId) {
    return ledgerRepo.listWastage(storeId);
  }

  async getTrialBalance(storeId) {
    return ledgerRepo.getTrialBalance(storeId);
  }
}

module.exports = new ReportService();
