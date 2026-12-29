const mongoose = require('mongoose');

const TripSession = require('../models/TripSession');
const Trip = require('../models/Trip');
const User = require('../models/User');
const CreditTransaction = require('../models/CreditTransaction');

const { calculateCarbon, calculateSaved } = require('../utils/carbon');
const { calculateCreditsEarned } = require('../utils/credits');

const ARRIVAL_RADIUS_METERS = 150;
const MAX_GPS_ACCURACY_METERS = 500;
const MIN_TRIP_DURATION_SECONDS = 30;
const MIN_LOCATION_SAMPLES = 3;
const MAX_LOCATION_SAMPLES = 1000;

const VALID_MODES = [
  'car',
  'motorcycle',
  'bus',
  'cycling',
  'walking',
  'electric_car',
];

const MAX_SPEED_KMH = {
  car: 160,
  motorcycle: 140,
  bus: 120,
  cycling: 60,
  walking: 15,
  electric_car: 160,
};

function isNumeric(value) {
  return typeof value === "number" && Number.isFinite(value);
}

function isValidLocation(location) {
  return (
    location &&
    isNumeric(location.latitude) &&
    isNumeric(location.longitude) &&
    isNumeric(location.accuracy) &&
    Number(location.latitude) >= -90 &&
    Number(location.latitude) <= 90 &&
    Number(location.longitude) >= -180 &&
    Number(location.longitude) <= 180 &&
    Number(location.accuracy) >= 0 &&
    Number(location.accuracy) <= MAX_GPS_ACCURACY_METERS
  );
}

function haversineDistance(lat1, lon1, lat2, lon2) {
  const earthRadius = 6371000;
  const toRadians = (degrees) => (degrees * Math.PI) / 180;

  const dLat = toRadians(lat2 - lat1);
  const dLon = toRadians(lon2 - lon1);

  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRadians(lat1)) *
      Math.cos(toRadians(lat2)) *
      Math.sin(dLon / 2) ** 2;

  return (
    earthRadius *
    2 *
    Math.atan2(Math.sqrt(a), Math.sqrt(1 - a))
  );
}

function calculateRouteDistance(samples) {
  let totalMeters = 0;

  for (let i = 1; i < samples.length; i++) {
    const previous = samples[i - 1];
    const current = samples[i];

    totalMeters += haversineDistance(
      previous.latitude,
      previous.longitude,
      current.latitude,
      current.longitude
    );
  }

  return totalMeters / 1000;
}

function validateMovement(samples, transportMode) {
  const maximumSpeed = MAX_SPEED_KMH[transportMode];

  for (let i = 1; i < samples.length; i++) {
    const previous = samples[i - 1];
    const current = samples[i];

    const timeDifference =
      (new Date(current.recordedAt).getTime() -
        new Date(previous.recordedAt).getTime()) /
      1000;

    if (timeDifference <= 0) {
      return 'Invalid GPS timestamp sequence.';
    }

    const distanceMeters = haversineDistance(
      previous.latitude,
      previous.longitude,
      current.latitude,
      current.longitude
    );

    const speedKmh = (distanceMeters / timeDifference) * 3.6;

    if (speedKmh > maximumSpeed) {
      return 'Unusually fast movement detected. Trip verification failed.';
    }
  }

  return null;
}

// START A GPS-VERIFIED TRIP
exports.startTripSession = async (req, res) => {
  try {
    const {
      origin,
      destination,
      transportMode,
      startLocation,
      destinationLocation,
    } = req.body;

    if (
      !origin ||
      !destination ||
      !VALID_MODES.includes(transportMode)
    ) {
      return res.status(400).json({
        success: false,
        message: 'Please provide valid trip details.',
      });
    }

    if (!isValidLocation(startLocation)) {
      return res.status(400).json({
        success: false,
        message: 'Your starting GPS location is invalid or inaccurate.',
      });
    }

    if (
      !destinationLocation ||
      !isNumeric(destinationLocation.latitude) ||
      !isNumeric(destinationLocation.longitude) ||
      Number(destinationLocation.latitude) < -90 ||
      Number(destinationLocation.latitude) > 90 ||
      Number(destinationLocation.longitude) < -180 ||
      Number(destinationLocation.longitude) > 180
    ) {
      return res.status(400).json({
        success: false,
        message: 'The destination coordinates are invalid.',
      });
    }

    const activeSession = await TripSession.findOne({
      userId: req.user._id,
      status: 'active',
    });

    if (activeSession) {
      return res.status(409).json({
        success: false,
        message: 'You already have an active GPS trip.',
      });
    }

    const startedAt = new Date();

    const tripSession = await TripSession.create({
      userId: req.user._id,
      origin: String(origin).trim().slice(0, 200),
      destination: String(destination).trim().slice(0, 200),
      transportMode,
      startLocation: {
        latitude: Number(startLocation.latitude),
        longitude: Number(startLocation.longitude),
        accuracy: Number(startLocation.accuracy),
      },
      destinationLocation: {
        latitude: Number(destinationLocation.latitude),
        longitude: Number(destinationLocation.longitude),
      },
      samples: [
        {
          latitude: Number(startLocation.latitude),
          longitude: Number(startLocation.longitude),
          accuracy: Number(startLocation.accuracy),
          recordedAt: startedAt,
        },
      ],
      startedAt,
      status: 'active',
    });

    return res.status(201).json({
      success: true,
      message: 'GPS trip started successfully.',
      data: {
        sessionId: tripSession._id,
        startedAt: tripSession.startedAt,
      },
    });
  } catch (error) {
    console.error('[GPS Trip] Start error:', error);

    return res.status(500).json({
      success: false,
      message: 'Unable to start your GPS trip.',
    });
  }
};

// SAVE A GPS LOCATION SAMPLE
exports.addTripLocation = async (req, res) => {
  try {
    const { sessionId } = req.params;
    const { latitude, longitude, accuracy, recordedAt } = req.body;

    if (!mongoose.Types.ObjectId.isValid(sessionId)) {
      return res.status(400).json({
        success: false,
        message: 'Invalid trip session.',
      });
    }

    const location = { latitude, longitude, accuracy };

    if (!isValidLocation(location)) {
      return res.status(400).json({
        success: false,
        message: 'GPS accuracy is insufficient. Please try again.',
      });
    }

    const sampleTime = recordedAt ? new Date(recordedAt) : new Date();

    if (Number.isNaN(sampleTime.getTime())) {
      return res.status(400).json({
        success: false,
        message: 'Invalid GPS timestamp.',
      });
    }

    if (sampleTime.getTime() > Date.now() + 10000) {
      return res.status(400).json({
        success: false,
        message: 'GPS timestamp cannot be in the future.',
      });
    }

    const tripSession = await TripSession.findOne({
      _id: sessionId,
      userId: req.user._id,
      status: 'active',
    });

    if (!tripSession) {
      return res.status(404).json({
        success: false,
        message: 'Active trip session not found.',
      });
    }

    if (tripSession.samples.length >= MAX_LOCATION_SAMPLES) {
      return res.status(400).json({
        success: false,
        message: 'Maximum GPS tracking samples reached.',
      });
    }

    const lastSample =
      tripSession.samples[tripSession.samples.length - 1];

    const lastTime = new Date(lastSample.recordedAt).getTime();

    if (sampleTime.getTime() <= lastTime) {
      return res.status(400).json({
        success: false,
        message: 'GPS samples must be recorded in chronological order.',
      });
    }

    if (sampleTime.getTime() - lastTime < 2000) {
      return res.status(429).json({
        success: false,
        message: 'Please wait before sending another GPS update.',
      });
    }

    const newSample = {
      latitude: Number(latitude),
      longitude: Number(longitude),
      accuracy: Number(accuracy),
      recordedAt: sampleTime,
    };

    const movementError = validateMovement(
      [lastSample, newSample],
      tripSession.transportMode
    );

    if (movementError) {
      return res.status(400).json({
        success: false,
        message: movementError,
      });
    }

    const updatedSession = await TripSession.findOneAndUpdate(
      {
        _id: sessionId,
        userId: req.user._id,
        status: 'active',
        samples: { $size: tripSession.samples.length },
      },
      {
        $push: { samples: newSample },
      },
      { new: true }
    );

    if (!updatedSession) {
      return res.status(409).json({
        success: false,
        message: 'Trip changed during GPS update. Please retry.',
      });
    }

    return res.json({
      success: true,
      message: 'GPS location recorded.',
      data: {
        samplesRecorded: updatedSession.samples.length,
      },
    });
  } catch (error) {
    console.error('[GPS Trip] Location error:', error);

    return res.status(500).json({
      success: false,
      message: 'Unable to record GPS location.',
    });
  }
};

// VERIFY ARRIVAL AND AWARD CREDITS
exports.completeTripSession = async (req, res) => {
  const mongoSession = await mongoose.startSession();

  try {
    const { sessionId } = req.params;

    if (!mongoose.Types.ObjectId.isValid(sessionId)) {
      return res.status(400).json({
        success: false,
        message: 'Invalid trip session.',
      });
    }

    let result;

    await mongoSession.withTransaction(async () => {
      const tripSession = await TripSession.findOne({
        _id: sessionId,
        userId: req.user._id,
        status: 'active',
      }).session(mongoSession);

      if (!tripSession) {
        throw new Error('ACTIVE_TRIP_NOT_FOUND');
      }

      const samples = tripSession.samples;

      if (samples.length < MIN_LOCATION_SAMPLES) {
        throw new Error('INSUFFICIENT_GPS_SAMPLES');
      }

      const completedAt = new Date();

      const durationSeconds =
        (completedAt.getTime() -
          new Date(tripSession.startedAt).getTime()) /
        1000;

      if (durationSeconds < MIN_TRIP_DURATION_SECONDS) {
        throw new Error('TRIP_DURATION_TOO_SHORT');
      }

      const lastSample = samples[samples.length - 1];

      const arrivalDistance = haversineDistance(
        lastSample.latitude,
        lastSample.longitude,
        tripSession.destinationLocation.latitude,
        tripSession.destinationLocation.longitude
      );

      if (arrivalDistance > ARRIVAL_RADIUS_METERS) {
        throw new Error('DESTINATION_NOT_REACHED');
      }

      const movementError = validateMovement(
        samples,
        tripSession.transportMode
      );

      if (movementError) {
        throw new Error('INVALID_MOVEMENT');
      }

      const distanceKm = calculateRouteDistance(samples);

      if (!Number.isFinite(distanceKm) || distanceKm < 0.1) {
        throw new Error('INVALID_TRIP_DISTANCE');
      }

      if (distanceKm > 1000) {
        throw new Error('TRIP_DISTANCE_TOO_LARGE');
      }

      const carbonEmitted = calculateCarbon(
        distanceKm,
        tripSession.transportMode
      );

      const carbonSaved = calculateSaved(
        distanceKm,
        tripSession.transportMode
      );

      const creditsEarned = Math.max(
        0,
        Number(calculateCreditsEarned(carbonSaved)) || 0
      );

      const [trip] = await Trip.create(
        [
          {
            userId: req.user._id,
            distance: Number(distanceKm.toFixed(2)),
            transportMode: tripSession.transportMode,
            carbonEmitted,
            carbonSaved,
            origin: tripSession.origin,
            destination: tripSession.destination,
            date: completedAt,
          },
        ],
        { session: mongoSession }
      );

      let updatedUser;

      if (creditsEarned > 0) {
        updatedUser = await User.findByIdAndUpdate(
          req.user._id,
          {
            $inc: {
              creditBalance: creditsEarned,
              totalCreditsEarned: creditsEarned,
            },
          },
          { new: true, session: mongoSession }
        );

        if (!updatedUser) {
          throw new Error('USER_NOT_FOUND');
        }

        await CreditTransaction.create(
          [
            {
              userId: req.user._id,
              type: 'credit',
              amount: creditsEarned,
              balance: updatedUser.creditBalance,
              reason: 'GPS-verified sustainable trip',
              tripId: trip._id,
            },
          ],
          { session: mongoSession }
        );
      } else {
        updatedUser = await User.findById(req.user._id).session(
          mongoSession
        );
      }

      const updatedTripSession = await TripSession.findOneAndUpdate(
        {
          _id: sessionId,
          userId: req.user._id,
          status: 'active',
        },
        {
          $set: {
            status: 'completed',
            completedAt,
            verifiedDistance: Number(distanceKm.toFixed(2)),
            tripId: trip._id,
          },
        },
        { new: true, session: mongoSession }
      );

      if (!updatedTripSession) {
        throw new Error('TRIP_ALREADY_COMPLETED');
      }

      result = {
        tripId: trip._id,
        distance: Number(distanceKm.toFixed(2)),
        carbonEmitted,
        carbonSaved,
        creditsEarned,
        creditBalance: updatedUser ? updatedUser.creditBalance : 0,
      };
    });

    return res.json({
      success: true,
      message: 'Your GPS-verified trip is complete!',
      data: result,
    });
  } catch (error) {
    console.error('[GPS Trip] Completion error:', error);

    const errors = {
      ACTIVE_TRIP_NOT_FOUND: [404, 'Active trip session not found.'],
      INSUFFICIENT_GPS_SAMPLES: [
        400,
        'More GPS tracking data is required before completing this trip.',
      ],
      TRIP_DURATION_TOO_SHORT: [
        400,
        'The trip duration is too short to verify.',
      ],
      DESTINATION_NOT_REACHED: [
        400,
        'You have not reached the selected destination yet.',
      ],
      INVALID_MOVEMENT: [
        400,
        'Unusual GPS movement detected. Trip verification failed.',
      ],
      INVALID_TRIP_DISTANCE: [
        400,
        'The recorded trip distance is too short or invalid.',
      ],
      TRIP_DISTANCE_TOO_LARGE: [
        400,
        'The recorded trip distance is outside the allowed limit.',
      ],
      USER_NOT_FOUND: [404, 'User account not found.'],
      TRIP_ALREADY_COMPLETED: [
        409,
        'This trip has already been completed.',
      ],
    };

    const knownError = errors[error.message];

    return res.status(knownError ? knownError[0] : 500).json({
      success: false,
      message: knownError
        ? knownError[1]
        : 'Unable to verify and complete your trip.',
    });
  } finally {
    await mongoSession.endSession();
  }
};

exports.getActiveTripSession = async (req, res) => {
  try {
    const activeSession = await TripSession.findOne({
      userId: req.user._id,
      status: 'active',
    })
      .select(
        '_id origin destination transportMode startLocation destinationLocation samples startedAt'
      )
      .lean();

    if (!activeSession) {
      return res.json({ success: true, data: null });
    }

    return res.json({
      success: true,
      data: {
        sessionId: activeSession._id,
        origin: activeSession.origin,
        destination: activeSession.destination,
        transportMode: activeSession.transportMode,
        startLocation: activeSession.startLocation,
        destinationLocation: activeSession.destinationLocation,
        samplesCount: activeSession.samples?.length || 0,
        startedAt: activeSession.startedAt,
      },
    });
  } catch (error) {
    console.error('[TripSession] getActiveTripSession error:', error);
    return res.status(500).json({
      success: false,
      message: 'Unable to check active GPS trip.',
    });
  }
};

exports.cancelTripSession = async (req, res) => {
  try {
    const { sessionId } = req.params;

    if (!mongoose.Types.ObjectId.isValid(sessionId)) {
      return res.status(400).json({
        success: false,
        message: 'Invalid trip session ID.',
      });
    }

    const updated = await TripSession.findOneAndUpdate(
      { _id: sessionId, userId: req.user._id, status: 'active' },
      { status: 'cancelled' },
      { new: true }
    );

    if (!updated) {
      return res.status(404).json({
        success: false,
        message: 'No active GPS trip found to cancel.',
      });
    }

    return res.json({
      success: true,
      message: 'Active GPS trip cancelled.',
    });
  } catch (error) {
    console.error('[TripSession] cancelTripSession error:', error);
    return res.status(500).json({
      success: false,
      message: 'Unable to cancel active GPS trip.',
    });
  }
};