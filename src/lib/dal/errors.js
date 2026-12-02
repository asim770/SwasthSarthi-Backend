export class AuthorizationError extends Error {
    statusCode;
    code;
    constructor(message, statusCode = 403, code = "AUTHORIZATION_DENIED") {
        super(message);
        this.name = "AuthorizationError";
        this.statusCode = statusCode;
        this.code = code;
        Object.setPrototypeOf(this, new.target.prototype);
    }
}
export class UnauthenticatedError extends AuthorizationError {
    constructor(message = "Authentication session required.") {
        super(message, 401, "UNAUTHENTICATED");
        this.name = "UnauthenticatedError";
    }
}
export class ForbiddenError extends AuthorizationError {
    constructor(message = "Access forbidden for current principal role or scope.") {
        super(message, 403, "FORBIDDEN");
        this.name = "ForbiddenError";
    }
}
export class ConsentRequiredError extends AuthorizationError {
    constructor(message = "Active electronic consent required to access patient clinical record.") {
        super(message, 403, "CONSENT_REQUIRED_OR_INVALID");
        this.name = "ConsentRequiredError";
    }
}
export class NotFoundError extends AuthorizationError {
    constructor(message = "Requested resource not found.") {
        super(message, 404, "NOT_FOUND");
        this.name = "NotFoundError";
    }
}
export class InvalidQueryError extends AuthorizationError {
    constructor(message = "Invalid query parameter or forbidden operator.") {
        super(message, 400, "INVALID_QUERY_PARAMETER");
        this.name = "InvalidQueryError";
    }
}
export class InvalidStateTransitionError extends AuthorizationError {
    constructor(message = "Invalid state transition for consent resource.") {
        super(message, 409, "INVALID_STATE_TRANSITION");
        this.name = "InvalidStateTransitionError";
    }
}
export class ValidationError extends AuthorizationError {
    constructor(message = "Validation failed for supplied input.") {
        super(message, 400, "VALIDATION_ERROR");
        this.name = "ValidationError";
    }
}
export class ConflictError extends AuthorizationError {
    constructor(message = "Resource already exists or conflicting state detected.") {
        super(message, 409, "CONFLICT");
        this.name = "ConflictError";
    }
}
