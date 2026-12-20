<?php
// The test reads and changes the stub's data through here.
require __DIR__ . '/init.php';
if ($_SERVER['REQUEST_METHOD'] === 'PUT') {
    $new = json_decode(file_get_contents('php://input'), true);
    stub_state(function () use ($new) {
        return $new;
    });
}
header('Content-Type: application/json');
echo json_encode(stub_state());
