<?php

use Illuminate\Support\Facades\Route;
use Paymenter\Extensions\Gateways\SudoPay\SudoPay;

// Called by SudoPay, not by a browser: no session, no CSRF token. Only a signed body is believed.
Route::post('/extensions/sudopay/webhook', [SudoPay::class, 'webhook'])->name('extensions.gateways.sudopay.webhook');
