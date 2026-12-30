/**
 * Garmin FIT Product ID Dictionary
 * Standard mapping of Garmin product IDs from FIT file_id and device_info messages
 */
const GARMIN_PRODUCT_MAP = {
  4257: 'Garmin Forerunner 265',
  4258: 'Garmin Forerunner 265S',
  4312: 'Garmin Forerunner 965',
  3992: 'Garmin Forerunner 955',
  3990: 'Garmin Forerunner 255',
  3991: 'Garmin Forerunner 255S',
  3589: 'Garmin Forerunner 55',
  3258: 'Garmin Forerunner 945',
  3076: 'Garmin Forerunner 245',
  3077: 'Garmin Forerunner 245 Music',
  3500: 'Garmin Fenix 7',
  3501: 'Garmin Fenix 7 Solar',
  3905: 'Garmin Fenix 7 Pro',
  3906: 'Garmin Epix Gen 2',
  4125: 'Garmin Epix Pro Gen 2',
  4374: 'Garmin Fenix 8',
  4375: 'Garmin Fenix 8 Solar',
  4376: 'Garmin Fenix E',
  4380: 'Garmin Enduro 3',
  3843: 'Garmin Venu 2',
  4255: 'Garmin Venu 3',
  4256: 'Garmin Venu 3S',
  3570: 'Garmin Instinct 2',
  4155: 'Garmin Instinct 2X',
  4156: 'Garmin Instinct Crossover',
  3110: 'Garmin Vivoactive 4',
  4260: 'Garmin Vivoactive 5',
};

function lookupGarminProduct(productId) {
  return GARMIN_PRODUCT_MAP[productId] || `Garmin Device (Model #${productId})`;
}

module.exports = { GARMIN_PRODUCT_MAP, lookupGarminProduct };
