const mongoose = require('mongoose');

const locationSampleSchema = new mongoose.Schema(
  {
    latitude: {
      type: Number,
      required: true,
      min: -90,
      max: 90,
    },
    longitude: {
      type: Number,
      required: true,
      min: -180,
      max: 180,
    },
    accuracy: {
      type: Number,
      required: true,
      min: 0,
    },
    recordedAt: {
      type: Date,
      required: true,
    },
  },
  { _id: false }
);

const tripSessionSchema = new mongoose.Schema(
  {
    userId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true,
      index: true,
    },

    origin: {
      type: String,
      required: true,
      maxlength: 200,
    },

    destination: {
      type: String,
      required: true,
      maxlength: 200,
    },

    transportMode: {
      type: String,
      enum: ['car', 'motorcycle', 'bus', 'cycling', 'walking', 'electric_car'],
      required: true,
    },

    startLocation: {
      latitude: { type: Number, required: true },
      longitude: { type: Number, required: true },
      accuracy: { type: Number, required: true },
    },

    destinationLocation: {
      latitude: { type: Number, required: true },
      longitude: { type: Number, required: true },
    },

    samples: {
      type: [locationSampleSchema],
      default: [],
    },

    status: {
      type: String,
      enum: ['active', 'completed', 'rejected', 'cancelled'],
      default: 'active',
    },

    startedAt: {
      type: Date,
      default: Date.now,
    },

    completedAt: {
      type: Date,
      default: null,
    },

    verifiedDistance: {
      type: Number,
      default: 0,
    },

    tripId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Trip',
      default: null,
    },
  },
  { timestamps: true }
);

tripSessionSchema.index({ userId: 1, status: 1 });
tripSessionSchema.index({ createdAt: 1 });

module.exports = mongoose.model('TripSession', tripSessionSchema);