import React from "react";
import { useTranslation } from "react-i18next";
import {
  Drawer,
  Box,
  Typography,
  IconButton,
  Slider,
  Select,
  MenuItem,
  FormControl,
  InputLabel,
  Stack,
  Tooltip,
} from "@mui/material";
import {
  PlayArrow as PlayIcon,
  Pause as PauseIcon,
  Stop as StopIcon,
  Speed as SpeedIcon,
} from "@mui/icons-material";
import { TTSState, TTSControls, formatTime } from "~/hooks/useTextToSpeech";

interface TextToSpeechDrawerProps {
  open: boolean;
  onClose: () => void;
  ttsState: TTSState;
  ttsControls: TTSControls;
}

export default function TextToSpeechDrawer({
  open,
  onClose,
  ttsState,
  ttsControls,
}: TextToSpeechDrawerProps) {
  const { t } = useTranslation();
  const { isPlaying, isPaused, rate, voice, availableVoices, isSupported, progress, currentTime, totalTime } = ttsState;
  const { play, pause, resume, stop, restart, setRate, setVoice } = ttsControls;

  const handlePlayPause = () => {
    if (isPlaying && !isPaused) {
      pause();
    } else if (isPaused) {
      resume();
    } else {
      play();
    }
  };

  const handleStop = () => {
    stop();
  };

  const handleRateChange = (_event: Event, newValue: number | number[]) => {
    const newRate = newValue as number;
    setRate(newRate);
    // If currently playing, restart from current position with new rate
    if (isPlaying) {
      // Small delay to allow state update before restart
      setTimeout(() => restart(), 50);
    }
  };

  const handleVoiceChange = (event: { target: { value: string } }) => {
    const selectedVoice = availableVoices.find((v) => v.name === event.target.value);
    if (selectedVoice) {
      setVoice(selectedVoice);
      // If currently playing, restart from current position with new voice
      if (isPlaying) {
        // Small delay to allow state update before restart
        setTimeout(() => restart(), 50);
      }
    }
  };

  if (!isSupported) {
    return (
      <Drawer
        anchor="bottom"
        open={open}
        onClose={onClose}
        slotProps={{
          paper: {
            sx: {
              borderTopLeftRadius: 16,
              borderTopRightRadius: 16,
              maxHeight: "50vh",
            },
          },
        }}
      >
        <Box sx={{ p: 3, textAlign: "center" }}>
          <Typography variant="h6" color="error">
            {t("tts.notSupported")}
          </Typography>
        </Box>
      </Drawer>
    );
  }

  // Speed marks for the slider
  const speedMarks = [
    { value: 0.5, label: "0.5x" },
    { value: 1, label: "1x" },
    { value: 1.5, label: "1.5x" },
    { value: 2, label: "2x" },
  ];

  return (
    <Drawer
      anchor="bottom"
      open={open}
      onClose={onClose}
      slotProps={{
        paper: {
          sx: {
            borderTopLeftRadius: 16,
            borderTopRightRadius: 16,
            maxHeight: "50vh",
          },
        },
      }}
    >
      <Box sx={{ p: 3 }}>
        <Typography variant="h6" sx={{ mb: 3, textAlign: "center" }}>
          {t("tts.title")}
        </Typography>

        <Stack spacing={3}>
          {/* Playback Controls */}
          <Box sx={{ display: "flex", justifyContent: "center", gap: 2 }}>
            <Tooltip
              title={
                isPlaying && !isPaused
                  ? t("tts.pause")
                  : isPaused
                    ? t("tts.resume")
                    : t("tts.play")
              }
            >
              <IconButton
                onClick={handlePlayPause}
                sx={{
                  bgcolor: "primary.main",
                  color: "primary.contrastText",
                  "&:hover": { bgcolor: "primary.dark" },
                  width: 56,
                  height: 56,
                }}
              >
                {isPlaying && !isPaused ? (
                  <PauseIcon sx={{ fontSize: 32 }} />
                ) : (
                  <PlayIcon sx={{ fontSize: 32 }} />
                )}
              </IconButton>
            </Tooltip>

            <Tooltip title={t("tts.stop")}>
              <IconButton
                onClick={handleStop}
                disabled={!isPlaying && !isPaused}
                sx={{
                  bgcolor: "grey.300",
                  color: "grey.700",
                  "&:hover": { bgcolor: "grey.400" },
                  "&:disabled": { bgcolor: "grey.200", color: "grey.400" },
                  width: 56,
                  height: 56,
                }}
              >
                <StopIcon sx={{ fontSize: 32 }} />
              </IconButton>
            </Tooltip>
          </Box>

          {/* Progress Slider */}
          {totalTime > 0 && (
            <Box>
              <Box sx={{ display: "flex", justifyContent: "space-between", mb: 1 }}>
                <Typography variant="body2" sx={{ color: "text.secondary" }}>
                  {formatTime(currentTime)}
                </Typography>
                <Typography variant="body2" sx={{ color: "text.secondary" }}>
                  {formatTime(totalTime)}
                </Typography>
              </Box>
              <Slider
                value={progress}
                min={0}
                max={100}
                disabled
                sx={{
                  '& .MuiSlider-thumb': {
                    width: 12,
                    height: 12,
                  },
                  '&.Mui-disabled': {
                    color: 'primary.main',
                    '& .MuiSlider-thumb': {
                      backgroundColor: 'primary.main',
                    },
                    '& .MuiSlider-track': {
                      backgroundColor: 'primary.main',
                    },
                  },
                }}
              />
            </Box>
          )}

          {/* Speed Control */}
          <Box>
            <Box sx={{ display: "flex", alignItems: "center", mb: 1 }}>
              <SpeedIcon sx={{ mr: 1, color: "text.secondary" }} />
              <Typography variant="body2" sx={{ color: "text.secondary" }}>
                {t("tts.speed", { rate })}
              </Typography>
            </Box>
            <Slider
              value={rate}
              onChange={handleRateChange}
              min={0.5}
              max={2}
              step={0.1}
              marks={speedMarks}
              valueLabelDisplay="auto"
              valueLabelFormat={(value) => `${value}x`}
            />
          </Box>

          {/* Voice Selection */}
          <FormControl fullWidth>
            <InputLabel id="voice-select-label">{t("tts.voice")}</InputLabel>
            <Select
              labelId="voice-select-label"
              value={voice?.name || ""}
              label={t("tts.voice")}
              onChange={handleVoiceChange}
            >
              {availableVoices.map((v) => (
                <MenuItem key={v.name} value={v.name}>
                  {v.name} ({v.lang})
                </MenuItem>
              ))}
            </Select>
          </FormControl>

          {/* Status indicator */}
          {isPlaying && (
            <Typography
              variant="body2"
              sx={{
                color: "text.secondary",
                textAlign: "center",
              }}>
              {isPaused ? t("tts.paused") : t("tts.reading")}
            </Typography>
          )}
        </Stack>
      </Box>
    </Drawer>
  );
}
