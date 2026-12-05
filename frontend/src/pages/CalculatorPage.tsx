import { useState, Suspense, lazy, useEffect, useRef } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { LazyMotion, domAnimation, m } from 'framer-motion';
import {
  Loader2,
  Check,
  MapPin,
  Navigation,
  Play,
  Square,
  ShieldCheck,
  X,
} from 'lucide-react';

import PageWrapper from '@/components/layout/PageWrapper';
import GlassCard from '@/components/ui/GlassCard';
import RouteInputForm from '@/components/calculator/RouteInputForm';
import CarbonMeter from '@/components/calculator/CarbonMeter';
import ComparisonBars from '@/components/charts/ComparisonBars';
import HumanEquivalents from '@/components/calculator/HumanEquivalents';
import SavingsCallout from '@/components/calculator/SavingsCallout';

import { useToast } from '@/components/ui/ToastContainer';
import { calculateCarbon } from '@/utils/carbon';
import api from '@/lib/axios';

import type { TransportMode } from '@/types';

const RouteMap = lazy(() => import('@/components/map/RouteMap'));

type GPSPosition = {
  latitude: number;
  longitude: number;
  accuracy: number;
  recordedAt: string;
};

function haversineDistance(
  lat1: number,
  lon1: number,
  lat2: number,
  lon2: number
): number {
  const R = 6371;
  const dLat = ((lat2 - lat1) * Math.PI) / 180;
  const dLon = ((lon2 - lon1) * Math.PI) / 180;

  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos((lat1 * Math.PI) / 180) *
      Math.cos((lat2 * Math.PI) / 180) *
      Math.sin(dLon / 2) ** 2;

  return (
    Math.round(
      R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a)) * 10
    ) / 10
  );
}

export default function CalculatorPage() {
  const [origin, setOrigin] = useState('');
  const [destination, setDestination] = useState('');

  const [originCoords, setOriginCoords] =
    useState<[number, number] | null>(null);

  const [destCoords, setDestCoords] =
    useState<[number, number] | null>(null);

  const [distance, setDistance] = useState(0);
  const [mode, setMode] = useState<TransportMode | null>(null);

  const [isSearching, setIsSearching] = useState(false);
  const [isLocatingOrigin, setIsLocatingOrigin] = useState(false);
  const [isStarting, setIsStarting] = useState(false);
  const [isCompleting, setIsCompleting] = useState(false);
  const [isCancelling, setIsCancelling] = useState(false);

  const [activeSessionId, setActiveSessionId] = useState<string | null>(
    null
  );

  const [samplesRecorded, setSamplesRecorded] = useState(1);
  const [trackingMessage, setTrackingMessage] = useState('');

  const [showSuccess, setShowSuccess] = useState(false);

  const watchIdRef = useRef<number | null>(null);
  const lastSampleTimeRef = useRef<number>(0);
  const sendingSampleRef = useRef(false);
  const lastSampleErrorRef = useRef<string>('');

  const queryClient = useQueryClient();
  const { addToast } = useToast();

  const emission = mode ? calculateCarbon(distance, mode) : 0;

  const isTracking = Boolean(activeSessionId);

  useEffect(() => {
    return () => {
      if (watchIdRef.current !== null) {
        navigator.geolocation.clearWatch(watchIdRef.current);
      }
    };
  }, []);

  // Calculate approximate route distance.
  useEffect(() => {
    if (originCoords && destCoords) {
      setDistance(
        haversineDistance(
          originCoords[0],
          originCoords[1],
          destCoords[0],
          destCoords[1]
        )
      );
    }
  }, [originCoords, destCoords]);

  // Load route planner information.
  useEffect(() => {
    try {
      const stored = sessionStorage.getItem('plannerRoute');

      if (stored) {
        const data = JSON.parse(stored) as {
          origin: string;
          dest: string;
          distance: number;
          mode: TransportMode;
        };

        setOrigin(data.origin || '');
        setDestination(data.dest || '');
        setDistance(data.distance || 0);
        setMode(data.mode || null);

        sessionStorage.removeItem('plannerRoute');

        addToast({
          type: 'success',
          title: 'Pre-filled from Route Planner!',
        });
      }
    } catch {
      // Ignore invalid stored data.
    }
  }, []);

  // Continuously monitor GPS location for an active trip session.
  const startGpsWatch = (sessionId: string) => {
    if (!navigator.geolocation) return;

    if (watchIdRef.current !== null) {
      navigator.geolocation.clearWatch(watchIdRef.current);
      watchIdRef.current = null;
    }

    watchIdRef.current = navigator.geolocation.watchPosition(
      (position) => {
        const gpsPosition: GPSPosition = {
          latitude: position.coords.latitude,
          longitude: position.coords.longitude,
          accuracy: position.coords.accuracy,
          recordedAt: new Date(position.timestamp).toISOString(),
        };

        if (gpsPosition.accuracy > 500) {
          setTrackingMessage(
            `GPS accuracy is ${Math.round(
              gpsPosition.accuracy
            )} metres. Waiting for a better signal...`
          );
          return;
        }

        void sendLocationSample(sessionId, gpsPosition);
      },
      (error) => {
        setTrackingMessage(
          error.code === error.PERMISSION_DENIED
            ? 'Location permission was denied. Tracking has stopped.'
            : 'GPS signal interrupted. Check your location settings.'
        );
      },
      {
        enableHighAccuracy: true,
        maximumAge: 0,
        timeout: 20000,
      }
    );
  };

  // Restore any active GPS trip session from the backend.
  const restoreActiveSession = async () => {
    try {
      const response = await api.get('/api/trips/active');
      const active = response.data?.data;
      if (!active?.sessionId) return false;

      setActiveSessionId(active.sessionId);
      setOrigin(active.origin || '');
      setDestination(active.destination || '');
      if (active.transportMode) {
        setMode(active.transportMode as TransportMode);
      }
      if (active.startLocation) {
        setOriginCoords([
          active.startLocation.latitude,
          active.startLocation.longitude,
        ]);
      }
      if (active.destinationLocation) {
        setDestCoords([
          active.destinationLocation.latitude,
          active.destinationLocation.longitude,
        ]);
      }
      setSamplesRecorded(active.samplesCount || 1);
      setTrackingMessage('Resumed active GPS trip. Tracking is active.');
      startGpsWatch(active.sessionId);
      return true;
    } catch {
      return false;
    }
  };

  useEffect(() => {
    void restoreActiveSession();
  }, []);

  // Convert GPS coordinates into an address.
  const reverseGeocode = async (lat: number, lng: number) => {
    try {
      const response = await fetch(
        `https://nominatim.openstreetmap.org/reverse?lat=${lat}&lon=${lng}&format=json`
      );

      if (!response.ok) {
        throw new Error('Reverse geocoding failed');
      }

      const data = await response.json();

      return (
        data.display_name?.split(',').slice(0, 3).join(',') ||
        `${lat.toFixed(4)}, ${lng.toFixed(4)}`
      );
    } catch {
      return `${lat.toFixed(4)}, ${lng.toFixed(4)}`;
    }
  };

  // Convert an address into GPS coordinates.
  const forwardGeocode = async (
    query: string
  ): Promise<[number, number] | null> => {
    try {
      const response = await fetch(
        `https://nominatim.openstreetmap.org/search?q=${encodeURIComponent(query)}&format=json&limit=1`
      );

      if (!response.ok) {
        return null;
      }

      const data = await response.json();

      if (data && data.length > 0) {
        return [
          parseFloat(data[0].lat),
          parseFloat(data[0].lon),
        ];
      }

      return null;
    } catch {
      return null;
    }
  };

  // Handle map clicks.
  const handleMapClick = async (lat: number, lng: number) => {
    setIsSearching(true);

    const address = await reverseGeocode(lat, lng);

    setIsSearching(false);

    if (!originCoords || (originCoords && destCoords)) {
      setOriginCoords([lat, lng]);
      setOrigin(address);
      setDestCoords(null);
      setDestination('');
    } else {
      setDestCoords([lat, lng]);
      setDestination(address);
    }
  };

  // Search origin.
  const handleSearchOrigin = async () => {
    if (!origin.trim()) return;

    setIsSearching(true);

    const coords = await forwardGeocode(origin);

    setIsSearching(false);

    if (coords) {
      setOriginCoords(coords);
    } else {
      addToast({
        type: 'error',
        title: 'Location not found',
        message: 'Try being more specific.',
      });
    }
  };

  // Fill starting point with the user's current geolocation.
  const handleUseCurrentLocation = () => {
    if (!navigator.geolocation) {
      addToast({
        type: 'error',
        title: 'Location unavailable',
        message: 'Your browser does not support geolocation.',
      });
      return;
    }

    setIsLocatingOrigin(true);
    navigator.geolocation.getCurrentPosition(
      async (position) => {
        const { latitude, longitude } = position.coords;
        setOriginCoords([latitude, longitude]);
        const address = await reverseGeocode(latitude, longitude);
        setOrigin(address);
        setIsLocatingOrigin(false);
      },
      (error) => {
        setIsLocatingOrigin(false);
        addToast({
          type: 'error',
          title: 'Could not get location',
          message:
            error.code === error.PERMISSION_DENIED
              ? 'Location permission was denied. Please allow location access.'
              : 'Unable to detect your current location.',
        });
      },
      { enableHighAccuracy: true, timeout: 15000, maximumAge: 30000 }
    );
  };

  // Search destination.
  const handleSearchDestination = async () => {
    if (!destination.trim()) return;

    setIsSearching(true);

    const coords = await forwardGeocode(destination);

    setIsSearching(false);

    if (coords) {
      setDestCoords(coords);
    } else {
      addToast({
        type: 'error',
        title: 'Location not found',
        message: 'Try being more specific.',
      });
    }
  };

  // Get the best available GPS position.
  // Retry location detection for up to 45 seconds.
  const getCurrentPosition = (): Promise<GPSPosition> => {
    return new Promise((resolve, reject) => {
      if (!navigator.geolocation) {
        reject(
          new Error('Geolocation is not supported by this browser.')
        );
        return;
      }

      let bestPosition: GPSPosition | null = null;
      let watchId: number | null = null;
      let finished = false;

      const finish = (
        position?: GPSPosition,
        error?: Error
      ) => {
        if (finished) return;

        finished = true;

        if (watchId !== null) {
          navigator.geolocation.clearWatch(watchId);
        }

        window.clearTimeout(timer);

        if (position) {
          resolve(position);
        } else {
          reject(
            error || new Error('Unable to get your location.')
          );
        }
      };

      const timer = window.setTimeout(() => {
        if (bestPosition) {
          finish(
            undefined,
            new Error(
              `Your device reported GPS accuracy of ${Math.round(
                bestPosition.accuracy
              )} metres. VERDI requires 500 metres or better. Try using a device with GPS support.`
            )
          );
        } else {
          finish(
            undefined,
            new Error(
              'GPS signal unavailable. Please check your location settings and try again.'
            )
          );
        }
      }, 45000);

      watchId = navigator.geolocation.watchPosition(
        (position) => {
          const current: GPSPosition = {
            latitude: position.coords.latitude,
            longitude: position.coords.longitude,
            accuracy: position.coords.accuracy,
            recordedAt: new Date(position.timestamp).toISOString(),
          };

          if (
            !bestPosition ||
            current.accuracy < bestPosition.accuracy
          ) {
            bestPosition = current;
          }

          setTrackingMessage(
            `Finding GPS location... Current accuracy: ${Math.round(
              current.accuracy
            )} metres.`
          );

          if (current.accuracy <= 500) {
            finish(current);
          }
        },
        (error) => {
          if (error.code === error.PERMISSION_DENIED) {
            finish(
              undefined,
              new Error(
                'Location permission denied. Please allow location access.'
              )
            );
          }
        },
        {
          enableHighAccuracy: true,
          timeout: 45000,
          maximumAge: 0,
        }
      );
    });
  };

  // Send GPS location to backend.
  const sendLocationSample = async (
    sessionId: string,
    position: GPSPosition,
    force = false
  ) => {
    const now = Date.now();

    if (sendingSampleRef.current && force) {
      await new Promise((resolve) => setTimeout(resolve, 1000));
    }

    if (sendingSampleRef.current) {
      lastSampleErrorRef.current = 'GPS update is still processing. Please retry.';
      return false;
    }

    if (!force && now - lastSampleTimeRef.current < 5000) {
      return true;
    }

    sendingSampleRef.current = true;
    lastSampleErrorRef.current = '';

    const sampleTimestamp = Math.max(
      Date.now(),
      new Date(position.recordedAt).getTime(),
      lastSampleTimeRef.current + 1
    );
    const recordedAt = new Date(sampleTimestamp).toISOString();

    try {
      await api.post(`/api/trips/${sessionId}/location`, {
        latitude: position.latitude,
        longitude: position.longitude,
        accuracy: position.accuracy,
        recordedAt,
      });

      lastSampleTimeRef.current = sampleTimestamp;

      setSamplesRecorded((previous) => previous + 1);
      setTrackingMessage('GPS location recorded successfully.');

      return true;
    } catch (error: any) {
      const message =
        error.response?.data?.message || 'GPS update failed.';

      lastSampleErrorRef.current = message;
      setTrackingMessage(message);

      return false;
    } finally {
      sendingSampleRef.current = false;
    }
  };

  // START GPS-VERIFIED TRIP.
  const handleStartTracking = async () => {
    if (!origin.trim() || !destination.trim() || !mode) {
      addToast({
        type: 'error',
        title: 'Complete your route first',
        message: 'Enter your origin, destination and transport mode.',
      });
      return;
    }

    if (!navigator.geolocation) {
      addToast({
        type: 'error',
        title: 'GPS unavailable',
        message: 'Please use a browser that supports location access.',
      });
      return;
    }

    setIsStarting(true);
    setTrackingMessage('Finding destination coordinates...');

    try {
      let destinationCoordinates = destCoords;

      if (!destinationCoordinates) {
        destinationCoordinates = await forwardGeocode(destination);

        if (!destinationCoordinates) {
          throw new Error(
            'Destination not found. Please enter a valid destination.'
          );
        }

        setDestCoords(destinationCoordinates);
      }

      setTrackingMessage(
        'Searching for the best available GPS signal...'
      );

      const currentPosition = await getCurrentPosition();

      const currentAddress = await reverseGeocode(
        currentPosition.latitude,
        currentPosition.longitude
      );

      const response = await api.post('/api/trips/start', {
        origin: currentAddress,
        destination: destination.trim(),
        transportMode: mode,

        startLocation: {
          latitude: currentPosition.latitude,
          longitude: currentPosition.longitude,
          accuracy: currentPosition.accuracy,
        },

        destinationLocation: {
          latitude: destinationCoordinates[0],
          longitude: destinationCoordinates[1],
        },
      });

      const sessionId = response.data.data.sessionId;

      if (!sessionId) {
        throw new Error('Backend did not return a trip session ID.');
      }

      setActiveSessionId(sessionId);
      setSamplesRecorded(1);

      lastSampleTimeRef.current = new Date(
        currentPosition.recordedAt
      ).getTime();

      setOrigin(currentAddress);

      setOriginCoords([
        currentPosition.latitude,
        currentPosition.longitude,
      ]);

      setTrackingMessage(
        `Trip started. GPS accuracy: ${Math.round(
          currentPosition.accuracy
        )} metres. Tracking is active.`
      );

      addToast({
        type: 'success',
        title: 'GPS trip started!',
        message: 'Your location is now being tracked.',
      });

      // Continuously monitor GPS location.
      startGpsWatch(sessionId);
    } catch (error: any) {
      if (error.response?.status === 409) {
        const restored = await restoreActiveSession();
        if (restored) {
          addToast({
            type: 'info',
            title: 'Active trip restored',
            message: 'Complete or cancel your existing GPS trip below.',
          });
          return;
        }
      }

      addToast({
        type: 'error',
        title: 'Could not start trip',
        message:
          error.response?.data?.message ||
          error.message ||
          'Please try again.',
      });

      setTrackingMessage('');
    } finally {
      setIsStarting(false);
    }
  };

  // Cancel an active GPS-verified trip.
  const handleCancelTracking = async () => {
    if (!activeSessionId) return;

    setIsCancelling(true);
    try {
      if (watchIdRef.current !== null) {
        navigator.geolocation.clearWatch(watchIdRef.current);
        watchIdRef.current = null;
      }

      await api.post(`/api/trips/${activeSessionId}/cancel`);

      setActiveSessionId(null);
      setSamplesRecorded(1);
      setTrackingMessage('');

      addToast({
        type: 'success',
        title: 'GPS trip cancelled',
        message: 'You can now start a new GPS-verified trip.',
      });
    } catch (error: any) {
      addToast({
        type: 'error',
        title: 'Could not cancel trip',
        message:
          error.response?.data?.message ||
          error.message ||
          'Please try again.',
      });
    } finally {
      setIsCancelling(false);
    }
  };

  // COMPLETE AND VERIFY GPS TRIP.
  const handleCompleteTracking = async () => {
    if (!activeSessionId) return;

    setIsCompleting(true);
    setTrackingMessage('Checking your current location...');

    try {
      const currentPosition = await getCurrentPosition();

      if (watchIdRef.current !== null) {
        navigator.geolocation.clearWatch(watchIdRef.current);
        watchIdRef.current = null;
      }

      const timeSinceLastSample =
        Date.now() - lastSampleTimeRef.current;

      if (timeSinceLastSample < 2000) {
        await new Promise((resolve) =>
          setTimeout(resolve, 2100 - timeSinceLastSample)
        );
      }

      let sampleSaved = await sendLocationSample(
        activeSessionId,
        currentPosition,
        true
      );

      if (
        !sampleSaved &&
        lastSampleErrorRef.current.toLowerCase().includes('please wait')
      ) {
        await new Promise((resolve) => setTimeout(resolve, 2100));
        sampleSaved = await sendLocationSample(
          activeSessionId,
          currentPosition,
          true
        );
      }

      if (!sampleSaved) {
        throw new Error(
          lastSampleErrorRef.current ||
            'Could not save the final GPS location. Please retry.'
        );
      }

      if (sendingSampleRef.current) {
        throw new Error(
          'GPS update is still processing. Please retry.'
        );
      }

      const response = await api.post(
        `/api/trips/${activeSessionId}/complete`
      );

      const result = response.data.data;

      setActiveSessionId(null);
      setTrackingMessage('');
      setSamplesRecorded(1);

      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ['trips'] }),
        queryClient.invalidateQueries({ queryKey: ['credits'] }),
        queryClient.invalidateQueries({ queryKey: ['trip-stats'] }),
      ]);

      setShowSuccess(true);
      setTimeout(() => setShowSuccess(false), 3000);

      addToast({
        type: 'success',
        title: 'GPS trip verified!',
        message: `${result.distance} km recorded. ${result.creditsEarned} credits earned.`,
      });
    } catch (error: any) {
      addToast({
        type: 'error',
        title: 'Trip verification failed',
        message:
          error.response?.data?.message ||
          error.message ||
          'Please continue tracking and try again.',
      });

      // Resume tracking if verification fails.
      if (activeSessionId) {
        startGpsWatch(activeSessionId);
      }
    } finally {
      setIsCompleting(false);
    }
  };

  const currentMarkers = [
    originCoords,
    destCoords,
  ].filter(Boolean) as [number, number][];

  return (
    <PageWrapper>
      <LazyMotion features={domAnimation}>
        <h1 className="font-display font-extrabold text-2xl sm:text-3xl text-verdi-primary mb-6 tracking-tight">
          Trip Calculator
        </h1>

        <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
          <div className="space-y-6">
            <GlassCard className="p-5 sm:p-6">
              <RouteInputForm
                origin={origin}
                destination={destination}
                distance={distance}
                mode={mode}
                onOriginChange={setOrigin}
                onDestinationChange={setDestination}
                onDistanceChange={setDistance}
                onModeChange={setMode}
                onSearchOrigin={handleSearchOrigin}
                onSearchDestination={handleSearchDestination}
                onUseCurrentLocation={handleUseCurrentLocation}
                isSearching={isSearching}
                isLocatingOrigin={isLocatingOrigin}
              />
            </GlassCard>

            {/* GPS VERIFIED TRIP */}
            <GlassCard className="p-5 sm:p-6 space-y-4">
              <div className="flex items-center gap-3">
                <div className="w-11 h-11 rounded-xl bg-verdi-accent/10 flex items-center justify-center">
                  <Navigation className="w-6 h-6 text-verdi-accent" />
                </div>

                <div>
                  <h3 className="font-display font-bold text-lg text-verdi-primary">
                    GPS-Verified Trip
                  </h3>

                  <p className="text-xs text-gray-500">
                    Track your actual journey to earn credits.
                  </p>
                </div>
              </div>

              <div className="rounded-xl bg-verdi-bg/60 dark:bg-black/20 p-4 space-y-2">
                <div className="flex items-center justify-between text-sm">
                  <span className="text-gray-500">
                    Tracking status
                  </span>

                  <span
                    className={`font-semibold ${
                      isTracking
                        ? 'text-green-600'
                        : 'text-gray-500'
                    }`}
                  >
                    {isTracking ? '● Active' : '● Not started'}
                  </span>
                </div>

                {isTracking && (
                  <>
                    <div className="flex items-center justify-between text-sm">
                      <span className="text-gray-500">
                        GPS samples
                      </span>

                      <span className="font-semibold text-verdi-primary">
                        {samplesRecorded}
                      </span>
                    </div>

                    <p className="text-xs text-green-600">
                      {trackingMessage}
                    </p>
                  </>
                )}

                {!isTracking && trackingMessage && (
                  <p className="text-xs text-gray-500">
                    {trackingMessage}
                  </p>
                )}
              </div>

              {!isTracking ? (
                <button
                  type="button"
                  onClick={handleStartTracking}
                  disabled={
                    !origin.trim() ||
                    !destination.trim() ||
                    !mode ||
                    isStarting
                  }
                  className="w-full h-[52px] rounded-xl font-display font-semibold text-white
                    bg-verdi-accent hover:shadow-glow disabled:bg-gray-300
                    disabled:text-gray-500 disabled:cursor-not-allowed
                    flex items-center justify-center gap-2 transition-all"
                >
                  {isStarting ? (
                    <>
                      <Loader2 className="w-5 h-5 animate-spin" />
                      Getting GPS...
                    </>
                  ) : (
                    <>
                      <Play className="w-5 h-5" />
                      Start GPS-Verified Trip
                    </>
                  )}
                </button>
              ) : (
                <div className="space-y-2.5">
                  <button
                    type="button"
                    onClick={handleCompleteTracking}
                    disabled={isCompleting || isCancelling}
                    className="w-full h-[52px] rounded-xl font-display font-semibold text-white
                      bg-green-600 hover:bg-green-700 disabled:opacity-60
                      flex items-center justify-center gap-2 transition-all"
                  >
                    {isCompleting ? (
                      <>
                        <Loader2 className="w-5 h-5 animate-spin" />
                        Verifying Trip...
                      </>
                    ) : (
                      <>
                        <Square className="w-5 h-5" />
                        Complete & Verify Trip
                      </>
                    )}
                  </button>

                  <button
                    type="button"
                    onClick={handleCancelTracking}
                    disabled={isCompleting || isCancelling}
                    className="w-full h-11 rounded-xl font-display font-medium text-sm text-red-500
                      bg-red-500/10 hover:bg-red-500/20 border border-red-500/30 disabled:opacity-60
                      flex items-center justify-center gap-2 transition-all"
                  >
                    {isCancelling ? (
                      <>
                        <Loader2 className="w-4 h-4 animate-spin" />
                        Cancelling Trip...
                      </>
                    ) : (
                      <>
                        <X className="w-4 h-4" />
                        Cancel Active Trip
                      </>
                    )}
                  </button>
                </div>
              )}

              <div className="flex items-start gap-2 text-xs text-gray-500">
                <ShieldCheck className="w-4 h-4 shrink-0 text-green-600" />

                <p>
                  Credits are awarded only after the backend verifies
                  your GPS journey and destination arrival.
                </p>
              </div>

              {showSuccess && (
                <div className="flex items-center gap-2 text-green-600 text-sm font-semibold">
                  <Check className="w-5 h-5" />
                  Your trip has been successfully verified!
                </div>
              )}
            </GlassCard>

            {/* Carbon estimate only */}
            <div className="rounded-xl border border-dashed border-verdi-accent/40 p-4">
              <p className="text-xs text-gray-500 flex items-center gap-2">
                <MapPin className="w-4 h-4" />
                The route calculator below estimates distance and
                emissions. It does not award credits.
              </p>
            </div>
          </div>

          {/* CARBON RESULTS */}
          <div className="space-y-5">
            <GlassCard className="p-5 sm:p-6 flex flex-col items-center">
              <h3 className="font-display font-bold text-base text-verdi-primary mb-2 self-start">
                Carbon Meter
              </h3>

              <CarbonMeter
                emission={emission}
                distance={distance}
                mode={mode}
              />
            </GlassCard>

            {distance > 0 && (
              <m.div
                initial={{ opacity: 0, y: 12 }}
                animate={{ opacity: 1, y: 0 }}
                transition={{ duration: 0.3 }}
              >
                <GlassCard className="p-5 sm:p-6">
                  <ComparisonBars
                    distance={distance}
                    selectedMode={mode}
                  />
                </GlassCard>
              </m.div>
            )}

            {emission > 0 && (
              <m.div
                initial={{ opacity: 0, y: 12 }}
                animate={{ opacity: 1, y: 0 }}
                transition={{ duration: 0.3, delay: 0.1 }}
              >
                <h4 className="font-display font-bold text-sm text-verdi-primary mb-3">
                  That's equivalent to...
                </h4>

                <HumanEquivalents grams={emission} />
              </m.div>
            )}

            <SavingsCallout distance={distance} mode={mode} />
          </div>
        </div>

        {/* MAP */}
        <div className="mt-6">
          <GlassCard className="p-4 overflow-hidden relative">
            <h3 className="font-display font-bold text-sm text-verdi-primary mb-3">
              Select Your Route on the Map
            </h3>

            {isSearching && (
              <div className="absolute top-12 right-6 z-[1000] bg-verdi-bg/80 backdrop-blur-sm p-2 rounded-full shadow-lg">
                <Loader2 className="w-5 h-5 text-verdi-accent animate-spin" />
              </div>
            )}

            <Suspense
              fallback={
                <div className="h-[500px] skeleton-shimmer rounded-xl" />
              }
            >
              <RouteMap
                markers={currentMarkers}
                onMapClick={handleMapClick}
                distance={distance}
              />
            </Suspense>
          </GlassCard>
        </div>
      </LazyMotion>
    </PageWrapper>
  );
}