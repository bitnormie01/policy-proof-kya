// Fail closed. The offline fixture controller is deliberately not a production entrypoint.
process.stderr.write('Demo unavailable: genuine setup and independent receipt verification are not integrated. No payment attempted.\n');
process.exitCode = 2;
