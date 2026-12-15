package io.cando.companion.auto;

import androidx.annotation.NonNull;
import androidx.car.app.CarAppService;
import androidx.car.app.Session;
import androidx.car.app.SessionInfo;
import androidx.car.app.validation.HostValidator;

/**
 * Android Auto Car App Library entry point exposing glancable in-dash CAN Do controls
 * (Live HV Battery Stats, Battery Preconditioning, Remote Climate, and Seat/Wheel Comfort).
 */
public class CanDoCarAppService extends CarAppService {
    @NonNull
    @Override
    public HostValidator createHostValidator() {
        // Allow Android Auto head units and Desktop Head Unit (DHU) for sideloaded companion builds
        return HostValidator.ALLOW_ALL_HOSTS_VALIDATOR;
    }

    @NonNull
    @Override
    public Session onCreateSession(@NonNull SessionInfo sessionInfo) {
        return new CanDoCarSession();
    }

    @SuppressWarnings("deprecation")
    @NonNull
    @Override
    public Session onCreateSession() {
        return new CanDoCarSession();
    }
}
