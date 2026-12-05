const express = require('express');
const router = express.Router();

const { isAuthenticated } = require('../middleware/auth.middleware');
const { tripLimiter, generalLimiter } = require('../middleware/rateLimit');

const {
  startTripSession,
  addTripLocation,
  completeTripSession,
  getActiveTripSession,
  cancelTripSession,
} = require('../controllers/tripSession.controller');

const {
  getTrips,
  getTripStats,
  deleteTrip,
} = require('../controllers/trip.controller');

// Existing trip history and statistics
router.get('/', isAuthenticated, getTrips);
router.get('/stats', isAuthenticated, getTripStats);

// GPS-verified trip workflow
router.get('/active', isAuthenticated, getActiveTripSession);
router.post('/start', isAuthenticated, tripLimiter, startTripSession);

router.post(
  '/:sessionId/location',
  isAuthenticated,
  generalLimiter,
  addTripLocation
);

router.post(
  '/:sessionId/complete',
  isAuthenticated,
  tripLimiter,
  completeTripSession
);

router.post(
  '/:sessionId/cancel',
  isAuthenticated,
  generalLimiter,
  cancelTripSession
);

// Block manual trip submissions.
// Only GPS-verified trips can generate rewards.
router.post('/', isAuthenticated, tripLimiter, (req, res) => {
  return res.status(403).json({
    success: false,
    message: 'Manual trip submissions are disabled. Start a GPS-verified trip to earn credits.',
  });
});

// Existing trip deletion
router.delete('/:id', isAuthenticated, generalLimiter, deleteTrip);

module.exports = router;